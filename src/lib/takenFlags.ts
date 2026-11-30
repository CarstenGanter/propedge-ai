import type { PrismaClient } from "@prisma/client";

type Db = Pick<PrismaClient, "pick" | "parlayLeg" | "bankrollEntry">;

/**
 * A pick is "taken" (Pick.placedReal, the analytics "picks I took" scope) only
 * when real money backs it: a leg of a slip marked as actually placed, or a
 * real single. A simulated slip never makes a pick taken, and removing one
 * entry never clears a pick another real entry still holds (2026-09-13: three
 * picks were flagged taken by a simulated slip alone).
 */
export function isTaken(backing: { realParlayLegs: number; realSingles: number }): boolean {
  return backing.realParlayLegs > 0 || backing.realSingles > 0;
}

/** Recompute Pick.placedReal for these picks from their entries. Returns the picks whose flag changed. */
export async function syncPickTakenFlags(db: Db, pickIds: string[]): Promise<{ id: string; placedReal: boolean }[]> {
  const ids = [...new Set(pickIds)];
  if (ids.length === 0) return [];
  const picks = await db.pick.findMany({ where: { id: { in: ids } }, select: { id: true, placedReal: true } });
  const changed: { id: string; placedReal: boolean }[] = [];
  for (const p of picks) {
    const [realParlayLegs, realSingles] = await Promise.all([
      db.parlayLeg.count({ where: { pickId: p.id, parlay: { placedReal: true } } }),
      db.bankrollEntry.count({ where: { pickId: p.id, entryType: "single", placedReal: true } }),
    ]);
    const taken = isTaken({ realParlayLegs, realSingles });
    if (taken !== p.placedReal) {
      await db.pick.update({ where: { id: p.id }, data: { placedReal: taken } });
      changed.push({ id: p.id, placedReal: taken });
    }
  }
  return changed;
}
