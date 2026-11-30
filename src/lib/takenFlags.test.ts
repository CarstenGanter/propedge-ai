import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createIsolatedDb } from "@/test/isolatedDb";
import { isTaken } from "./takenFlags";

vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("server-only", () => ({}));

describe("isTaken", () => {
  it("needs real money behind the pick", () => {
    expect(isTaken({ realParlayLegs: 0, realSingles: 0 })).toBe(false);
    expect(isTaken({ realParlayLegs: 1, realSingles: 0 })).toBe(true);
    expect(isTaken({ realParlayLegs: 0, realSingles: 1 })).toBe(true);
  });
});

// Real queries against a fresh migrated SQLite file, never prisma/dev.db.
createIsolatedDb();
const { prisma } = await import("@/lib/db/client");
const { createParlay, deleteParlayAction } = await import("@/server/actions/parlays");
const { setPickBet } = await import("@/server/actions/bankroll");

async function makePick(name: string) {
  const prop = await prisma.playerProp.create({
    data: {
      date: "2026-11-29", sport: "NFL", league: "NFL", playerName: name, team: "DET", opponent: "CHI",
      propType: "Receiving Yards", line: 40.5, direction: "OVER", source: "test",
    },
  });
  return prisma.pick.create({
    data: {
      playerPropId: prop.id, date: "2026-11-29", confidenceScore: 55, edgeScore: 0, riskLevel: "Medium",
      rank: 1, recommendedStake: 3, reasoningSummary: "", deepDiveAnalysis: "",
    },
  });
}
const taken = async (id: string) => (await prisma.pick.findUniqueOrThrow({ where: { id } })).placedReal;

describe("Pick.placedReal follows real entries only", () => {
  let a: string, b: string, c: string;
  beforeAll(async () => {
    a = (await makePick("Leg A")).id;
    b = (await makePick("Leg B")).id;
    c = (await makePick("Leg C")).id;
  });
  afterAll(async () => prisma.$disconnect());

  it("a simulated slip does not mark its picks taken; a real one does; deleting the simulated one keeps a shared pick taken", async () => {
    const sim = await createParlay({ name: "sim", stake: 3, payoutMultiplier: 3.5, pickIds: [a, b], placedReal: false });
    expect(await taken(a)).toBe(false);
    expect(await taken(b)).toBe(false);

    const real = await createParlay({ name: "real", stake: 3, payoutMultiplier: 3.5, pickIds: [b, c], placedReal: true });
    expect(await taken(b)).toBe(true);
    expect(await taken(c)).toBe(true);

    await deleteParlayAction(sim.id!);
    expect(await taken(a)).toBe(false);
    expect(await taken(b)).toBe(true); // still held by the real slip

    await deleteParlayAction(real.id!);
    expect(await taken(b)).toBe(false);
    expect(await taken(c)).toBe(false);
  });

  it("un-marking a single leaves a pick taken while a real slip still holds it", async () => {
    const real = await createParlay({ name: "real", stake: 3, payoutMultiplier: 3.5, pickIds: [a, c], placedReal: true });
    await setPickBet({ pickId: a, mode: "single", stake: 2, placedReal: true });
    expect(await taken(a)).toBe(true);
    await setPickBet({ pickId: a, mode: "none" });
    expect(await taken(a)).toBe(true);
    await deleteParlayAction(real.id!);
    expect(await taken(a)).toBe(false);
  });
});
