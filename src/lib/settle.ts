import "server-only";
import { prisma } from "@/lib/db/client";
import { playedLine, settleParlay, settleProp, settleSingle } from "@/lib/settlement";
import { legSettlement } from "@/lib/legContract";
import type { Direction, SettlementStatus } from "@/types";

export interface SettleOptions {
  actualResult?: number | null;
  /** Force a status (e.g. manual push/void) instead of deriving from the result. */
  status?: SettlementStatus;
  /** Replaces the pick's note — the Settle dialog, where you edit the note itself. */
  note?: string;
  /** Added after the pick's note, never replacing it — automatic settlement explaining itself. */
  appendNote?: string;
}

/** The pick's note after settlement: a dialog note replaces, an automatic one is appended (pure). */
export function settledNote(existing: string | null, opts: Pick<SettleOptions, "note" | "appendNote">): string | null {
  const base = opts.note ?? existing;
  if (!opts.appendNote) return base;
  return base ? `${base}\n${opts.appendNote}` : opts.appendNote;
}

/** Settle a single pick, cascading to its bankroll entry and any parlay legs. */
export async function settlePickById(pickId: string, opts: SettleOptions) {
  const pick = await prisma.pick.findUnique({
    where: { id: pickId },
    include: { playerProp: true },
  });
  if (!pick) throw new Error("Pick not found");

  const prop = pick.playerProp;
  const status: SettlementStatus =
    opts.status ??
    settleProp(playedLine(prop.line, prop.underdogLine), prop.direction as Direction, opts.actualResult ?? prop.actualResult);

  const actual =
    opts.actualResult !== undefined ? opts.actualResult : prop.actualResult;

  await prisma.$transaction(async (tx) => {
    await tx.playerProp.update({
      where: { id: prop.id },
      data: { status, actualResult: actual },
    });
    await tx.pick.update({
      where: { id: pick.id },
      data: { status, actualResult: actual, userNote: settledNote(pick.userNote, opts) },
    });

    // Update any single-bet bankroll entry tied to this pick.
    const entries = await tx.bankrollEntry.findMany({
      where: { pickId: pick.id, entryType: "single" },
    });
    for (const entry of entries) {
      const result = settleSingle(entry.stake, status, prop.payoutMultiplier ?? 2);
      await tx.bankrollEntry.update({
        where: { id: entry.id },
        data: {
          payout: result.payout,
          profitLoss: result.profitLoss,
          status: result.status,
        },
      });
    }

    // Update parlay legs referencing this pick, then re-settle affected parlays.
    // A frozen leg is graded on its own submitted line; a legacy leg (saved
    // before 2026-11-30) takes the pick's result.
    const legs = await tx.parlayLeg.findMany({ where: { pickId: pick.id } });
    for (const leg of legs) {
      await tx.parlayLeg.update({ where: { id: leg.id }, data: { status: legSettlement(leg, status, actual) } });
    }
    const parlayIds = [...new Set(legs.map((l) => l.parlayId))];
    for (const parlayId of parlayIds) {
      await recalcParlayTx(tx, parlayId);
    }
  });

  return { status, actualResult: actual };
}

type Tx = Parameters<Parameters<typeof prisma.$transaction>[0]>[0];

async function recalcParlayTx(tx: Tx, parlayId: string) {
  const parlay = await tx.parlay.findUnique({
    where: { id: parlayId },
    include: { legs: true },
  });
  if (!parlay) return;

  const legStatuses = parlay.legs.map((l) => l.status as SettlementStatus);
  const result = settleParlay(parlay.stake, parlay.payoutMultiplier, legStatuses);

  await tx.parlay.update({
    where: { id: parlayId },
    data: {
      status: result.status,
      actualPayout: result.status === "pending" ? null : result.payout,
      profitLoss: result.status === "pending" ? null : result.profitLoss,
    },
  });

  const entry = await tx.bankrollEntry.findFirst({
    where: { parlayId, entryType: "parlay" },
  });
  if (entry) {
    await tx.bankrollEntry.update({
      where: { id: entry.id },
      data: {
        payout: result.status === "pending" ? 0 : result.payout,
        profitLoss: result.status === "pending" ? 0 : result.profitLoss,
        status: result.status,
      },
    });
  }
}
