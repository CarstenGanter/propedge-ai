import { afterAll, describe, expect, it, vi } from "vitest";
import { createIsolatedDb } from "@/test/isolatedDb";
import { freezeLegContract, FROZEN_AT_SUBMISSION, isFrozen, LEGACY_UNFROZEN, legDisplay, legSettlement } from "./legContract";

vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("server-only", () => ({}));

const pick = { confidenceScore: 57, scoringProfile: "distribution", marketProb: 0.55, modelVersion: "v2.0.0" };
const prop = { line: 22.5, underdogLine: 24.5, direction: "UNDER", propType: "Receiving Yards", playerName: "Kimani Vidal", playerTeamId: "24", underdogPickMultiplier: 1.71 };

describe("freezeLegContract", () => {
  it("captures the line played (Underdog's), the side, the payout tag and both probabilities", () => {
    expect(freezeLegContract(pick, prop, "pred-1")).toEqual({
      contractProvenance: FROZEN_AT_SUBMISSION,
      submittedLine: 24.5,
      submittedDirection: "UNDER",
      submittedPropType: "Receiving Yards",
      submittedPlayerName: "Kimani Vidal",
      submittedTeam: "24",
      submittedModifier: 1.71,
      submittedModifierProvenance: "user_entered",
      submittedModelProb: 0.57,
      submittedMarketProb: 0.55,
      submittedModelVersion: "v2.0.0",
      predictionLogId: "pred-1",
    });
  });

  it("never treats a non-probability score as a probability, nor invents a payout tag", () => {
    const c = freezeLegContract({ ...pick, scoringProfile: "balanced" }, { ...prop, underdogLine: null, underdogPickMultiplier: null }, null);
    expect(c.submittedModelProb).toBeNull();
    expect(c.submittedLine).toBe(22.5);
    expect(c.submittedModifier).toBeNull();
    expect(c.submittedModifierProvenance).toBeNull();
  });
});

describe("legSettlement", () => {
  const frozen = { contractProvenance: FROZEN_AT_SUBMISSION, submittedLine: 24.5, submittedDirection: "UNDER" };
  const legacy = { contractProvenance: LEGACY_UNFROZEN, submittedLine: null, submittedDirection: null };

  it("grades a frozen leg on its own line, whatever the pick was graded on", () => {
    expect(legSettlement(frozen, "miss", 23)).toBe("hit"); // UNDER 24.5 → 23 hits
    expect(legSettlement(frozen, "hit", 25)).toBe("miss");
    expect(legSettlement({ ...frozen, submittedLine: 23 }, "miss", 23)).toBe("push");
  });

  it("a legacy leg takes its pick's result; a void voids every leg", () => {
    expect(legSettlement(legacy, "miss", 23)).toBe("miss");
    expect(legSettlement(frozen, "void", null)).toBe("void");
    expect(legSettlement(frozen, "pending", null)).toBe("pending");
  });

  it("isFrozen needs the provenance and the line and side", () => {
    expect(isFrozen(frozen)).toBe(true);
    expect(isFrozen(legacy)).toBe(false);
    expect(isFrozen({ ...frozen, submittedLine: null })).toBe(false);
  });

  it("legDisplay shows the frozen line, or the legacy pick's played line (never the books')", () => {
    expect(legDisplay({ ...frozen, submittedPropType: null, submittedPlayerName: null }, prop)).toMatchObject({ line: 24.5, frozen: true });
    expect(legDisplay({ ...legacy, submittedPropType: null, submittedPlayerName: null }, { ...prop, underdogLine: 21.5 })).toMatchObject({ line: 21.5, frozen: false });
  });
});

// A saved slip against a fresh migrated SQLite file, never prisma/dev.db.
createIsolatedDb();
const { prisma } = await import("@/lib/db/client");
const { createParlay } = await import("@/server/actions/parlays");
const { settlePickById } = await import("@/lib/settle");

describe("a saved slip keeps its contract when the prop changes afterwards", () => {
  afterAll(async () => prisma.$disconnect());

  it("re-entering the Underdog line after saving changes neither the leg's line nor how it settles", async () => {
    const mk = async (name: string, underdogLine: number) => {
      const pp = await prisma.playerProp.create({
        data: { date: "2026-11-29", sport: "NFL", league: "NFL", playerName: name, team: "LAC", opponent: "KC", propType: "Receiving Yards", line: 22.5, underdogLine, direction: "UNDER", source: "test" },
      });
      return prisma.pick.create({
        data: { playerPropId: pp.id, date: "2026-11-29", confidenceScore: 55, edgeScore: 0, riskLevel: "Medium", rank: 1, recommendedStake: 3, reasoningSummary: "", deepDiveAnalysis: "", scoringProfile: "distribution" },
      });
    };
    const a = await mk("Kimani Vidal", 24.5);
    const b = await mk("Other Player", 30.5);
    const slip = await createParlay({ name: "real", stake: 3, payoutMultiplier: 3.5, pickIds: [a.id, b.id], placedReal: true });

    // What applyUnderdogLine writes when a line is re-entered after submission.
    await prisma.playerProp.update({ where: { id: a.playerPropId }, data: { underdogLine: 22.5 } });

    const legBefore = await prisma.parlayLeg.findFirstOrThrow({ where: { parlayId: slip.id, pickId: a.id } });
    expect(legBefore.submittedLine).toBe(24.5);
    expect(legBefore.contractProvenance).toBe(FROZEN_AT_SUBMISSION);

    await settlePickById(a.id, { actualResult: 23 }); // pick now graded UNDER 22.5 → miss; the slip's leg was UNDER 24.5 → hit
    await settlePickById(b.id, { actualResult: 10 });
    expect((await prisma.pick.findUniqueOrThrow({ where: { id: a.id } })).status).toBe("miss");
    expect((await prisma.parlayLeg.findFirstOrThrow({ where: { parlayId: slip.id, pickId: a.id } })).status).toBe("hit");
    const settled = await prisma.parlay.findUniqueOrThrow({ where: { id: slip.id } });
    expect(settled.status).toBe("won");
    expect(settled.profitLoss).toBe(7.5);
  });
});
