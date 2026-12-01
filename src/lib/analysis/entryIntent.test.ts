import { afterAll, describe, expect, it, vi } from "vitest";
import { createIsolatedDb } from "@/test/isolatedDb";
import { capEntryIntent, entryIntentFor, isRecommended, normalizeEntryMeta, quoteKey, quoteStatusFor } from "./entryIntent";
import { buildConsensus, type RawQuote } from "./marketConsensus";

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

describe("capEntryIntent", () => {
  it("keeps RECOMMENDED only when every leg is a three-group exact-line price", () => {
    expect(capEntryIntent("RECOMMENDED", true)).toBe("RECOMMENDED");
    expect(capEntryIntent("RECOMMENDED", false)).toBe("TRACKED_NEGATIVE_EV");
    expect(capEntryIntent("SIMULATED", false)).toBe("SIMULATED");
    expect(capEntryIntent(null, false)).toBeNull();
  });
});

/**
 * A stored market: three agreeing groups at 40.5, one book at 42.5. 40.5 is a
 * three-group exact line; 41.5 sits between posted lines, so it is a curve read.
 */
function snapshotJson(quotedAt: Date): string {
  const T = "Receiving Yards";
  const lastUpdate = quotedAt.toISOString();
  const raw: RawQuote[] = [
    { book: "fanduel", line: 40.5, over: -115, under: -105, lastUpdate },
    { book: "draftkings", line: 40.5, over: -112, under: -108, lastUpdate },
    { book: "betmgm", line: 40.5, over: -110, under: -110, lastUpdate },
    { book: "williamhill_us", line: 42.5, over: 105, under: -125, lastUpdate },
  ];
  const { model, quotes } = buildConsensus(T, raw);
  return JSON.stringify({ v: 2, consensus: model, quotes: quotes.map((q) => ({ book: q.book, line: q.line, over: q.over, under: q.under, status: q.status, lastUpdate: q.lastUpdate })), fetchedAt: lastUpdate });
}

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

describe("saving a real slip with a curve-priced leg", () => {
  async function pickAt(name: string, underdogLine: number, marketDataJson: string) {
    const pp = await prisma.playerProp.create({
      data: { date: "2026-12-06", sport: "NFL", league: "NFL", playerName: name, team: name.slice(0, 3).toUpperCase(), opponent: "OPP", propType: "Receiving Yards", line: 40.5, underdogLine, direction: "OVER", source: "test", marketDataJson },
    });
    const k = await prisma.pick.create({
      data: { playerPropId: pp.id, date: "2026-12-06", confidenceScore: 60, edgeScore: 0, riskLevel: "Medium", rank: 1, recommendedStake: 3, reasoningSummary: "", deepDiveAnalysis: "", marketProb: 0.6 },
    });
    return k.id;
  }

  it("is saved as a tracked real entry, never recommended, even when the client claims it", async () => {
    const json = snapshotJson(new Date(Date.now() - 20 * 60_000));
    const exact = await pickAt("Exact Leg", 40.5, json);
    const curve = await pickAt("Curve Leg", 41.5, json);
    const r = await createParlay({ name: "curve", stake: 3, payoutMultiplier: 3.5, pickIds: [exact, curve], placedReal: true, quoteStatus: "PLATFORM_CONFIRMED", entryIntent: "RECOMMENDED" });
    expect(r.ok).toBe(true);
    expect(await prisma.parlay.findUniqueOrThrow({ where: { id: r.id! } })).toMatchObject({ placedReal: true, entryIntent: "TRACKED_NEGATIVE_EV" });
  });

  it("is saved as simulated when not placed", async () => {
    const json = snapshotJson(new Date(Date.now() - 20 * 60_000));
    const r = await createParlay({ name: "sim", stake: 3, payoutMultiplier: 3.5, pickIds: [await pickAt("Exact Sim", 40.5, json), await pickAt("Curve Sim", 41.5, json)], placedReal: false, entryIntent: "RECOMMENDED" });
    expect(await prisma.parlay.findUniqueOrThrow({ where: { id: r.id! } })).toMatchObject({ placedReal: false, entryIntent: "SIMULATED" });
  });

  it("keeps RECOMMENDED when every leg is a three-group exact line, current at saving", async () => {
    const json = snapshotJson(new Date(Date.now() - 20 * 60_000));
    const r = await createParlay({ name: "exact", stake: 3, payoutMultiplier: 3.5, pickIds: [await pickAt("Exact A", 40.5, json), await pickAt("Exact B", 40.5, json)], placedReal: true, entryIntent: "RECOMMENDED" });
    expect(await prisma.parlay.findUniqueOrThrow({ where: { id: r.id! } })).toMatchObject({ entryIntent: "RECOMMENDED" });
  });

  it("does not keep RECOMMENDED on exact lines whose quotes are past the 6 h cap at saving", async () => {
    const json = snapshotJson(new Date(Date.now() - 7 * 3_600_000));
    const r = await createParlay({ name: "stale", stake: 3, payoutMultiplier: 3.5, pickIds: [await pickAt("Stale A", 40.5, json), await pickAt("Stale B", 40.5, json)], placedReal: true, entryIntent: "RECOMMENDED" });
    expect(await prisma.parlay.findUniqueOrThrow({ where: { id: r.id! } })).toMatchObject({ entryIntent: "TRACKED_NEGATIVE_EV" });
  });
});
