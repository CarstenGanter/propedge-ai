import { afterAll, describe, expect, it, vi } from "vitest";
import { createIsolatedDb } from "@/test/isolatedDb";

vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("server-only", () => ({}));

// A fresh migrated SQLite file, never prisma/dev.db.
createIsolatedDb();
const { prisma } = await import("@/lib/db/client");
const { createParlay, confirmReducedPayout } = await import("@/server/actions/parlays");
const { settlePickById, recalcParlay } = await import("@/lib/settle");

async function makePick(name: string, team: string, line = 40.5) {
  const pp = await prisma.playerProp.create({
    data: { date: "2026-11-29", sport: "NFL", league: "NFL", playerName: name, team: "HOME", opponent: "AWAY", playerTeamId: team, propType: "Receiving Yards", line, direction: "OVER", source: "test" },
  });
  return prisma.pick.create({
    data: { playerPropId: pp.id, date: "2026-11-29", confidenceScore: 55, edgeScore: 0, riskLevel: "Medium", rank: 1, recommendedStake: 3, reasoningSummary: "", deepDiveAnalysis: "" },
  });
}
const snapshot = async (parlayId: string) => {
  const p = await prisma.parlay.findUniqueOrThrow({ where: { id: parlayId } });
  const e = await prisma.bankrollEntry.findMany({ where: { parlayId } });
  const total = await prisma.bankrollEntry.aggregate({ _sum: { profitLoss: true, payout: true } });
  return { status: p.status, actualPayout: p.actualPayout, profitLoss: p.profitLoss, rule: p.settlementRule, entries: e.map((x) => [x.status, x.payout, x.profitLoss]), total: total._sum };
};

describe("settlement is idempotent", () => {
  afterAll(async () => prisma.$disconnect());

  it("re-running settlement on a settled slip changes nothing and never double-counts P/L", async () => {
    const a = await makePick("A One", "1");
    const b = await makePick("B Two", "2");
    const slip = await createParlay({ name: "real", stake: 3, payoutMultiplier: 3.5, pickIds: [a.id, b.id], placedReal: true });
    await settlePickById(a.id, { actualResult: 50 });
    await settlePickById(b.id, { actualResult: 60 });
    const first = await snapshot(slip.id!);
    expect(first).toMatchObject({ status: "won", actualPayout: 10.5, profitLoss: 7.5, rule: "all_hit" });

    await settlePickById(a.id, { actualResult: 50 });
    await settlePickById(b.id, { actualResult: 60 });
    await recalcParlay(slip.id!);
    expect(await snapshot(slip.id!)).toEqual(first);
  });

  it("a reduced slip waits for its confirmed payout, then stays settled through re-settlement", async () => {
    const a = await makePick("C Three", "3");
    const b = await makePick("D Four", "4");
    const c = await makePick("E Five", "5");
    const slip = await createParlay({ name: "real 3", stake: 3, payoutMultiplier: 6.71, pickIds: [a.id, b.id, c.id], placedReal: true });
    await settlePickById(a.id, { actualResult: 50 });
    await settlePickById(b.id, { actualResult: 50 });
    await settlePickById(c.id, { status: "void", actualResult: null });
    const provisional = await snapshot(slip.id!);
    expect(provisional).toMatchObject({ status: "provisional_reduced", actualPayout: null, profitLoss: null, rule: "reduced_needs_payout" });
    expect(provisional.entries).toEqual([["pending", 0, 0]]);

    expect(await confirmReducedPayout(slip.id!, 10.77)).toEqual({ ok: true });
    const confirmed = await snapshot(slip.id!);
    expect(confirmed).toMatchObject({ status: "won", actualPayout: 10.77, profitLoss: 7.77, rule: "reduced_confirmed" });

    await settlePickById(a.id, { actualResult: 50 });
    await recalcParlay(slip.id!);
    expect(await snapshot(slip.id!)).toEqual(confirmed);
    // Only a slip waiting for its payout can be confirmed.
    expect((await confirmReducedPayout(slip.id!, 99)).ok).toBe(false);
  });
});
