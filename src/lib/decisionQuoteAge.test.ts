import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createIsolatedDb } from "@/test/isolatedDb";
import { MAX_QUOTE_AGE_MS, oldestCapCheckedQuoteAgeMs, type RawQuote } from "@/lib/analysis/marketConsensus";
import { decisionQuoteRecord } from "@/lib/decisionRead";

vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("server-only", () => ({}));

const MIN = 60_000;
const NOW = Date.parse("2026-12-06T17:00:00Z");
const ago = (minutes: number) => new Date(NOW - minutes * MIN).toISOString();

/**
 * Three sportsbooks at 40.5 quoted 30, 200 and 90 minutes before the decision;
 * Underdog (a pick'em site, never priced) at 600; a one-sided book at 500; one
 * book with no time of its own, fetched 45 minutes before.
 */
const quotes: (RawQuote & { status: string })[] = [
  { book: "fanduel", line: 40.5, over: -115, under: -105, lastUpdate: ago(30), status: "used" },
  { book: "draftkings", line: 40.5, over: -112, under: -108, lastUpdate: ago(200), status: "used" },
  { book: "betmgm", line: 40.5, over: -110, under: -110, lastUpdate: ago(90), status: "used" },
  { book: "underdog", line: 40.5, over: -137, under: -137, lastUpdate: ago(600), status: "dfs" },
  { book: "bovada", line: 40.5, over: -110, under: null, lastUpdate: ago(500), status: "one-sided" },
  { book: "williamhill_us", line: 41.5, over: -105, under: -115, status: "used" },
];
const snapshot = (fetchedMinutesAgo: number, qs: typeof quotes = quotes) =>
  JSON.stringify({ v: 2, consensus: { propType: "Receiving Yards" }, quotes: qs, fetchedAt: ago(fetchedMinutesAgo) });

describe("oldestCapCheckedQuoteAgeMs", () => {
  it("is the oldest sportsbook main-line quote the cap checks, ignoring pick'em sites and one-sided quotes", () => {
    expect(oldestCapCheckedQuoteAgeMs(quotes, NOW)).toBe(200 * MIN);
  });

  it("reports an age past the 6 h cap instead of hiding it — the cap is what is being measured", () => {
    const old = quotes.map((q) => ({ ...q, lastUpdate: ago(7 * 60) }));
    expect(oldestCapCheckedQuoteAgeMs(old, NOW)).toBeGreaterThan(MAX_QUOTE_AGE_MS);
  });

  it("ignores a quote made after the decision (no lookahead)", () => {
    expect(oldestCapCheckedQuoteAgeMs([{ ...quotes[0], lastUpdate: ago(-5) }], NOW)).toBeNull();
  });
});

describe("decisionQuoteRecord", () => {
  const at = new Date(NOW);

  it("times a quote without its own lastUpdate by the fetch, as consensusOf does for the cap", () => {
    // Fetched 250 minutes ago: williamhill_us (no lastUpdate) is now the oldest.
    expect(decisionQuoteRecord(snapshot(250), at)).toEqual({ decisionAt: at, quoteAgeAtDecisionMs: 250 * MIN });
    expect(decisionQuoteRecord(snapshot(45), at).quoteAgeAtDecisionMs).toBe(200 * MIN);
  });

  it("judges a snapshot with no stored quotes by its fetch time, and has no age without a snapshot", () => {
    expect(decisionQuoteRecord(snapshot(120, []), at).quoteAgeAtDecisionMs).toBe(120 * MIN);
    expect(decisionQuoteRecord(null, at)).toEqual({ decisionAt: at, quoteAgeAtDecisionMs: null });
  });

  it("stores no age that would overflow the 32-bit column", () => {
    expect(decisionQuoteRecord(snapshot(60 * 24 * 30, []), at).quoteAgeAtDecisionMs).toBeNull();
  });
});

// Against a fresh migrated SQLite file, never prisma/dev.db.
createIsolatedDb();
const { prisma } = await import("@/lib/db/client");
const { setUnderdogLines } = await import("@/server/actions/picks");
const { createParlay } = await import("@/server/actions/parlays");

async function demoPick(name: string, json: string | null) {
  // Demo, so re-scoring on a typed line uses the offline demo providers.
  const pp = await prisma.playerProp.create({
    data: { date: "2026-12-06", sport: "NFL", league: "NFL", playerName: name, team: name.slice(0, 3).toUpperCase(), opponent: "OPP", propType: "Receiving Yards", line: 40.5, direction: "OVER", source: "test", isDemo: true, marketDataJson: json },
  });
  return prisma.pick.create({
    data: { playerPropId: pp.id, date: "2026-12-06", confidenceScore: 60, edgeScore: 0, riskLevel: "Medium", rank: 1, recommendedStake: 3, reasoningSummary: "", deepDiveAnalysis: "", isDemo: true },
  });
}

describe("decision-time quote age, persisted", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(NOW);
  });
  afterEach(() => vi.useRealTimers());
  afterAll(async () => prisma.$disconnect());

  it("is recorded on the pick when Underdog's line is typed, and again when its payout is", async () => {
    const legacy = await demoPick("Legacy Row", snapshot(45));
    const k = await demoPick("Line Typed", snapshot(45));
    await setUnderdogLines([{ pickId: k.id, line: 40.5 }]);
    expect(await prisma.pick.findUniqueOrThrow({ where: { id: k.id } })).toMatchObject({ decisionAt: new Date(NOW), quoteAgeAtDecisionMs: 200 * MIN });

    vi.setSystemTime(NOW + 15 * MIN);
    await setUnderdogLines([{ pickId: k.id, pickMultiplier: 2.1 }]);
    expect(await prisma.pick.findUniqueOrThrow({ where: { id: k.id } })).toMatchObject({ decisionAt: new Date(NOW + 15 * MIN), quoteAgeAtDecisionMs: 215 * MIN });

    // A row nobody typed into stays null: nothing is backfilled.
    expect(await prisma.pick.findUniqueOrThrow({ where: { id: legacy.id } })).toMatchObject({ decisionAt: null, quoteAgeAtDecisionMs: null });
  });

  it("is recorded on each slip leg at saving, against that leg's own quotes", async () => {
    const a = await demoPick("Leg A", snapshot(45));
    const b = await demoPick("Leg B", snapshot(45, quotes.map((q) => ({ ...q, lastUpdate: ago(400) }))));
    const old = await prisma.parlay.create({
      data: { date: "2026-11-29", name: "legacy", stake: 3, payoutMultiplier: 3, legs: { create: [{ pickId: a.id }] } },
      include: { legs: true },
    });
    const r = await createParlay({ name: "timed", stake: 3, payoutMultiplier: 3.5, pickIds: [a.id, b.id], placedReal: false });
    const legs = await prisma.parlayLeg.findMany({ where: { parlayId: r.id! } });
    const age = Object.fromEntries(legs.map((l) => [l.pickId, l.quoteAgeAtDecisionMs]));
    expect(age[a.id]).toBe(200 * MIN);
    expect(age[b.id]).toBe(400 * MIN); // past the 6 h cap, recorded as measured
    for (const l of legs) expect(l.decisionAt).toEqual(new Date(NOW));

    const legacyLeg = await prisma.parlayLeg.findUniqueOrThrow({ where: { id: old.legs[0].id } });
    expect(legacyLeg).toMatchObject({ decisionAt: null, quoteAgeAtDecisionMs: null });
  });
});
