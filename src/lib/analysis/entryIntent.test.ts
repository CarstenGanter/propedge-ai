import { afterAll, describe, expect, it, vi } from "vitest";
import { createIsolatedDb } from "@/test/isolatedDb";
import { entryIntentFor, isRecommended, normalizeEntryMeta, quoteKey, quoteStatusFor } from "./entryIntent";

vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("server-only", () => ({}));

const legs = [
  { pickId: "a", line: 24.5, direction: "UNDER", pickMultiplier: 1.71 },
  { pickId: "b", line: 6.5, direction: "OVER", pickMultiplier: null },
];

describe("quote status", () => {
  const confirmed = quoteKey(legs, 3.08);

  it("is confirmed only for exactly the slip it was confirmed for, in any leg order", () => {
    expect(quoteStatusFor(confirmed, quoteKey([...legs].reverse(), 3.08))).toBe("PLATFORM_CONFIRMED");
    expect(quoteStatusFor(null, confirmed)).toBe("ESTIMATED");
  });

  it("reverts to an estimate the moment a leg, line, side, payout tag or the total changes", () => {
    const changed = [
      quoteKey([legs[0], { ...legs[1], pickId: "c" }], 3.08), // a different leg
      quoteKey([legs[0], { ...legs[1], line: 7.5 }], 3.08), // a line
      quoteKey([legs[0], { ...legs[1], direction: "UNDER" }], 3.08), // a side
      quoteKey([{ ...legs[0], pickMultiplier: 1.6 }, legs[1]], 3.08), // a pick's payout tag
      quoteKey(legs, 3.2), // the total
      quoteKey([legs[0]], 3.08), // a leg dropped
    ];
    for (const key of changed) expect(quoteStatusFor(confirmed, key)).toBe("ESTIMATED");
  });
});

describe("entry intent", () => {
  it("recommends only on the books' numbers, positive and not overconfident", () => {
    expect(isRecommended({ verdict: "positive", overconfident: false }, "books")).toBe(true);
    expect(isRecommended({ verdict: "positive", overconfident: false }, "model")).toBe(false);
    expect(isRecommended({ verdict: "positive", overconfident: true }, "books")).toBe(false);
    expect(isRecommended({ verdict: "negative", overconfident: false }, "books")).toBe(false);
  });

  it("a real negative-EV entry is tracked, not recommended; an unplaced one is simulated", () => {
    expect(entryIntentFor({ placedReal: true, recommended: false })).toBe("TRACKED_NEGATIVE_EV");
    expect(entryIntentFor({ placedReal: true, recommended: true })).toBe("RECOMMENDED");
    expect(entryIntentFor({ placedReal: false, recommended: true })).toBe("SIMULATED");
  });

  it("the server forces SIMULATED for an unplaced slip and drops unknown values", () => {
    expect(normalizeEntryMeta({ placedReal: false, quoteStatus: "PLATFORM_CONFIRMED", entryIntent: "RECOMMENDED" })).toEqual({
      quoteStatus: "PLATFORM_CONFIRMED", entryIntent: "SIMULATED", multiplierProvenance: "user_entered",
    });
    expect(normalizeEntryMeta({ placedReal: true, quoteStatus: "bogus", entryIntent: "SIMULATED" })).toEqual({
      quoteStatus: null, entryIntent: null, multiplierProvenance: null,
    });
  });
});

// Saving against a fresh migrated SQLite file, never prisma/dev.db.
createIsolatedDb();
const { prisma } = await import("@/lib/db/client");
const { createParlay } = await import("@/server/actions/parlays");

describe("saving a real negative-EV slip", () => {
  afterAll(async () => prisma.$disconnect());

  it("is allowed, and stored as tracked with an estimated quote — never as recommended", async () => {
    const ids: string[] = [];
    for (const name of ["Neg One", "Neg Two"]) {
      const pp = await prisma.playerProp.create({
        data: { date: "2026-11-29", sport: "NFL", league: "NFL", playerName: name, team: "H", opponent: "A", propType: "Receptions", line: 3.5, direction: "OVER", source: "test" },
      });
      const k = await prisma.pick.create({
        data: { playerPropId: pp.id, date: "2026-11-29", confidenceScore: 45, edgeScore: 0, riskLevel: "High", rank: 1, recommendedStake: 3, reasoningSummary: "", deepDiveAnalysis: "", marketProb: 0.45 },
      });
      ids.push(k.id);
    }
    const r = await createParlay({ name: "tracked", stake: 3, payoutMultiplier: 3.5, pickIds: ids, placedReal: true, quoteStatus: "ESTIMATED", entryIntent: "TRACKED_NEGATIVE_EV" });
    expect(r.ok).toBe(true);
    const saved = await prisma.parlay.findUniqueOrThrow({ where: { id: r.id! } });
    expect(saved).toMatchObject({ placedReal: true, quoteStatus: "ESTIMATED", entryIntent: "TRACKED_NEGATIVE_EV", multiplierProvenance: "suggested" });
  });
});
