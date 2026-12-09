import "server-only";
import { prisma } from "@/lib/db/client";
import { playedLine, settleParlay, settlementWrites, settleProp, settleSingle } from "@/lib/settlement";
import { legSettlement } from "@/lib/legContract";
import { LEGACY_UNRESOLVED } from "@/lib/ledger";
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
    include: { legs: { include: { pick: { select: { playerProp: { select: { playerTeamId: true } } } } } } },
  });
  if (!parlay) return;
  // An unresolved legacy slip is never settled automatically: it waits for a receipt.
  if (parlay.ledgerStatus === LEGACY_UNRESOLVED) return;

  // Each leg's team: frozen at submission, else (legacy legs) the pick's player team.
  const legs = parlay.legs.map((l) => ({
    status: l.status as SettlementStatus,
    team: l.submittedTeam ?? l.pick.playerProp.playerTeamId,
  }));
  const result = settleParlay(parlay.stake, parlay.payoutMultiplier, legs, {
    confirmedPayout: parlay.confirmedPayout,
    payoutMode: parlay.multiplierProvenance === "prizepicks_flex" ? "prizepicks_flex" : "standard",
  });
  const writes = settlementWrites(result);

  // Set, never increment: re-running settlement writes the same values.
  await tx.parlay.update({ where: { id: parlayId }, data: writes.parlay });
  await tx.bankrollEntry.updateMany({ where: { parlayId, entryType: "parlay" }, data: writes.entry });
}

/** Re-settle one slip from its legs as they stand (after a confirmed payout, or to repair). */
export async function recalcParlay(parlayId: string) {
  await prisma.$transaction(async (tx) => recalcParlayTx(tx, parlayId));
}
