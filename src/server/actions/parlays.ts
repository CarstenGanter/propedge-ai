"use server";

import { revalidatePath } from "next/cache";
import { prisma } from "@/lib/db/client";
import { playedLine, PRIZEPICKS_FLEX_PAYOUTS } from "@/lib/settlement";
import { addPropToBoard } from "@/lib/addToBoard";
import { recalcParlay } from "@/lib/settle";
import { freezeLegContract, legSettlement } from "@/lib/legContract";
import { capEntryIntent, normalizeEntryMeta } from "@/lib/analysis/entryIntent";
import { decisionLineRead, decisionQuoteRecord, isExactLineConsensus } from "@/lib/decisionRead";
import { parlayPayout } from "@/lib/analysis/parlayCorrelation";
import { todaySlate } from "@/lib/utils/dates";
import { syncPickTakenFlags } from "@/lib/takenFlags";
import type { Direction, SettlementStatus } from "@/types";

function revalidateAll() {
  for (const p of ["/", "/parlays", "/analytics", "/results", "/nfl", "/nba"]) revalidatePath(p);
}

export async function createParlay(input: {
  name: string;
  stake: number;
  payoutMultiplier: number;
  pickIds: string[];
  placedReal?: boolean;
  date?: string;
  /** ESTIMATED | PLATFORM_CONFIRMED — see entryIntent.ts. */
  quoteStatus?: string | null;
  /** RECOMMENDED | TRACKED_NEGATIVE_EV | SIMULATED — forced to SIMULATED when not placed. */
  entryIntent?: string | null;
  /** "prizepicks_flex" enables PrizePicks Flex Play tier settlement (5/5=10x, 4/5=2x, 3/5=0.4x, push reverts). */
  payoutMode?: "standard" | "prizepicks_flex";
}): Promise<{ ok: boolean; id?: string; error?: string }> {
  if (input.pickIds.length < 2) {
    return { ok: false, error: "A parlay needs at least 2 legs." };
  }
  const picks = await prisma.pick.findMany({ where: { id: { in: input.pickIds } }, include: { playerProp: true } });
  if (picks.length !== input.pickIds.length) {
    return { ok: false, error: "One or more picks could not be found." };
  }

  const stake = input.stake > 0 ? input.stake : 5;
  const multiplier = input.payoutMultiplier > 0 ? input.payoutMultiplier : 1;
  const { projectedPayout } = parlayPayout(stake, multiplier);
  const date = input.date ?? todaySlate();
  const decisionAt = new Date();

  // Freeze each leg's contract as entered: settlement grades these, never the
  // live prop, so a line re-entered later cannot change this slip.
  const legs = await Promise.all(
    picks.map(async (p) => {
      const line = playedLine(p.playerProp.line, p.playerProp.underdogLine);
      const forecast = await prisma.propPrediction.findFirst({
        where: { playerPropId: p.playerPropId, source: "live", line, createdAt: { lte: new Date() } },
        orderBy: { createdAt: "desc" },
        select: { id: true },
      });
      const contract = freezeLegContract(p, p.playerProp, forecast?.id ?? null);
      const exactLine = isExactLineConsensus(decisionLineRead(p.playerProp.marketDataJson, line, decisionAt));
      return {
        row: {
          pickId: p.id,
          ...contract,
          status: legSettlement(contract, p.status as SettlementStatus, p.playerProp.actualResult),
          // Quote age at saving, for testing the 6 h cap on December's slates.
          ...decisionQuoteRecord(p.playerProp.marketDataJson, decisionAt),
        },
        exactLine,
      };
    }),
  );
  // Recommended only when every leg is Playable-grade at the moment of saving.
  const meta = normalizeEntryMeta({ placedReal: Boolean(input.placedReal), quoteStatus: input.quoteStatus, entryIntent: input.entryIntent });
  const entryIntent = capEntryIntent(meta.entryIntent, legs.every((l) => l.exactLine));

  const parlay = await prisma.parlay.create({
    data: {
      date,
      name: input.name.trim() || `Parlay ${date}`,
      stake,
      payoutMultiplier: multiplier,
      projectedPayout,
      placedReal: Boolean(input.placedReal),
      isDemo: picks.every((p) => p.isDemo),
      ...meta,
      ...(input.payoutMode === "prizepicks_flex" ? { multiplierProvenance: "prizepicks_flex" } : {}),
      entryIntent,
      legs: { create: legs.map((l) => l.row) },
    },
    include: { legs: true },
  });

  // Track the parlay stake in the bankroll (pending until settled).
  await prisma.bankrollEntry.create({
    data: {
      date,
      parlayId: parlay.id,
      entryType: "parlay",
      stake,
      payout: 0,
      profitLoss: 0,
      status: "pending",
      placedReal: Boolean(input.placedReal),
      isDemo: parlay.isDemo,
    },
  });

  // If every leg is already decided, settle immediately.
  if (!parlay.legs.some((l) => l.status === "pending")) await recalcParlay(parlay.id);

  // A real slip marks its legs as taken; a simulated one leaves them alone.
  await syncPickTakenFlags(prisma, input.pickIds);

  revalidateAll();
  return { ok: true, id: parlay.id };
}

export async function voidParlay(id: string): Promise<{ ok: boolean }> {
  await prisma.parlay.update({
    where: { id },
    data: { status: "void", actualPayout: null, profitLoss: 0 },
  });
  await prisma.bankrollEntry.updateMany({
    where: { parlayId: id, entryType: "parlay" },
    data: { status: "void", payout: 0, profitLoss: 0 },
  });
  revalidateAll();
  return { ok: true };
}

export async function deleteParlayAction(id: string): Promise<{ ok: boolean }> {
  const legs = await prisma.parlayLeg.findMany({ where: { parlayId: id }, select: { pickId: true } });
  await prisma.bankrollEntry.deleteMany({ where: { parlayId: id } });
  await prisma.parlay.delete({ where: { id } });
  // Picks another real entry still holds stay taken.
  await syncPickTakenFlags(prisma, legs.map((l) => l.pickId));
  revalidateAll();
  return { ok: true };
}

/**
 * Record the payout Underdog actually paid on a reduced slip (status
 * provisional_reduced: every remaining leg hit after a void) and settle it.
 * The reduced payout is never computed — it is typed from Underdog.
 */
export async function confirmReducedPayout(id: string, payout: number): Promise<{ ok: boolean; error?: string }> {
  if (!Number.isFinite(payout) || payout < 0) return { ok: false, error: "Enter the total payout returned (0 or more)." };
  const p = await prisma.parlay.findUnique({ where: { id } });
  if (!p) return { ok: false, error: "Slip not found." };
  const isPrizePicksFlex = p.multiplierProvenance === "prizepicks_flex";
  if (p.status !== "provisional_reduced" && !isPrizePicksFlex) {
    return { ok: false, error: "Only a reduced slip waiting for its payout (or a PrizePicks Flex slip) can be confirmed." };
  }
  const audit = [
    ...(p.auditJson ? (JSON.parse(p.auditJson) as unknown[]) : []),
    {
      at: new Date().toISOString(),
      field: "confirmedPayout",
      from: p.confirmedPayout,
      to: payout,
      source: isPrizePicksFlex ? "operator, from PrizePicks receipt" : "operator, from Underdog",
    },
  ];
  await prisma.parlay.update({ where: { id }, data: { confirmedPayout: payout, auditJson: JSON.stringify(audit) } });
  await recalcParlay(id);
  revalidateAll();
  return { ok: true };
}

/**
 * One-click PrizePicks Flex Play builder: adds each selected cross-sport
 * PrizePicks edge to the board at its exact PrizePicks line/direction, then
 * creates a `prizepicks_flex` parlay with the matching Flex Play top multiplier.
 */
export async function createPrizePicksFlexSlip(input: {
  legs: { propId: string; line: number; direction: Direction }[];
  stake: number;
  placedReal: boolean;
  payoutMultiplier?: number;
  name?: string;
  date?: string;
}): Promise<{ ok: boolean; id?: string; error?: string }> {
  const n = input.legs.length;
  const table = PRIZEPICKS_FLEX_PAYOUTS[n];
  if (!table || n < 3 || n > 6) {
    return { ok: false, error: "PrizePicks Flex Play supports 3 to 6 legs (5-Flex or 6-Flex is optimal)." };
  }
  if (!Number.isFinite(input.stake) || input.stake <= 0) {
    return { ok: false, error: "Stake must be greater than $0." };
  }

  const pickIds: string[] = [];
  for (const leg of input.legs) {
    const added = await addPropToBoard(leg.propId, { line: leg.line, direction: leg.direction });
    if (!added.ok || !added.pickId) {
      return { ok: false, error: added.error ?? "Failed to add one of the selected PrizePicks legs." };
    }
    pickIds.push(added.pickId);
  }

  const topMult =
    input.payoutMultiplier != null && Number.isFinite(input.payoutMultiplier) && input.payoutMultiplier > 1
      ? input.payoutMultiplier
      : (table[n] ?? 10);
  const date = input.date ?? todaySlate();
  return createParlay({
    name: input.name?.trim() || `PrizePicks ${n}-Flex (${date})`,
    stake: input.stake,
    payoutMultiplier: topMult,
    pickIds,
    placedReal: input.placedReal,
    date,
    quoteStatus: "PLATFORM_CONFIRMED",
    entryIntent: "RECOMMENDED",
    payoutMode: "prizepicks_flex",
  });
}
