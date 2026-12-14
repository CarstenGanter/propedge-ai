import { describe, expect, it } from "vitest";
import { PRIZEPICKS_FIVE_FLEX_BAR } from "@/lib/analysis/pickemMath";
import { buildConsensus, type RawQuote } from "@/lib/analysis/marketConsensus";
import type { MarketSnapshot } from "@/lib/marketSnapshot";
import {
  hasTwoTeams,
  prizePicksFlexSlipEV,
  recommendedFlexStake,
  selectBestFlexSlip,
  type CrossSportPrizePicksEdge,
} from "./prizePicksFlexBuilder";
import { buildPrizePicksScorecard } from "./prizePicksScorecard";

function edge(overrides: Partial<CrossSportPrizePicksEdge> & { propId: string; playerName: string }): CrossSportPrizePicksEdge {
  return {
    sport: "NBA",
    date: "2026-12-14",
    gameStartTime: "2026-12-15T00:00:00Z",
    playerTeamId: null,
    team: "Team A",
    opponent: "Team B",
    propType: "Rebounds",
    direction: "OVER",
    prizePicksLine: 5,
    booksLine: 5.5,
    prob: 0.57,
    value: 0.57 / 0.549,
    flexValue: 0.57 / PRIZEPICKS_FIVE_FLEX_BAR,
    source: "CURVE",
    onBoard: false,
    ...overrides,
  };
}

describe("prizePicksFlexSlipEV", () => {
  it("evaluates to ~0 EV at the exact 5-Flex break-even bar", () => {
    const res = prizePicksFlexSlipEV(Array(5).fill(PRIZEPICKS_FIVE_FLEX_BAR));
    expect(res).not.toBeNull();
    expect(res!.ev).toBeCloseTo(0, 4);
    expect(res!.topMultiplier).toBe(10);
    expect(res!.quarterKellyFraction).toBeCloseTo(0, 4);
  });

  it("computes positive EV, exact hit probabilities, and safe Quarter-Kelly sizing for 58% legs", () => {
    const res = prizePicksFlexSlipEV([0.58, 0.58, 0.58, 0.58, 0.58]);
    expect(res).not.toBeNull();
    expect(res!.ev).toBeGreaterThan(0.15);
    expect(res!.pFullHit).toBeCloseTo(Math.pow(0.58, 5), 6);
    expect(res!.pAnyCash).toBeGreaterThan(0.6);
    expect(res!.quarterKellyFraction).toBeGreaterThan(0);
    expect(res!.quarterKellyFraction).toBeLessThanOrEqual(0.08);

    // On a $25 bankroll, Quarter-Kelly recommends a small, survivable stake (never $10).
    const stake = recommendedFlexStake(25, res!.quarterKellyFraction, 3);
    expect(stake).toBeGreaterThanOrEqual(1);
    expect(stake).toBeLessThanOrEqual(2.5);
  });

  it("returns null for unsupported leg counts (< 3)", () => {
    expect(prizePicksFlexSlipEV([0.58, 0.58])).toBeNull();
  });
});

describe("selectBestFlexSlip", () => {
  it("pools NFL + NBA edges, deduplicates players, prefers EXACT_LINE, and enforces 2+ teams", () => {
    const pool: CrossSportPrizePicksEdge[] = [
      edge({ propId: "1", sport: "NFL", playerName: "Player A", team: "Panthers", flexValue: 1.04, source: "CURVE" }),
      edge({ propId: "2", sport: "NFL", playerName: "Player A", team: "Panthers", flexValue: 1.07, source: "CURVE" }), // duplicate player, higher EV
      edge({ propId: "3", sport: "NBA", playerName: "Player B", team: "Celtics", flexValue: 1.03, source: "EXACT_LINE", prob: 0.56 }),
      edge({ propId: "4", sport: "NBA", playerName: "Player C", team: "Nets", flexValue: 1.05, source: "CURVE" }),
      edge({ propId: "5", sport: "NFL", playerName: "Player D", team: "Dolphins", flexValue: 1.06, source: "CURVE" }),
      edge({ propId: "6", sport: "NBA", playerName: "Player E", team: "Spurs", flexValue: 1.045, source: "CURVE" }),
    ];
    const sel = selectBestFlexSlip(pool, 5);
    expect(sel.ready).toBe(true);
    expect(sel.selected).toHaveLength(5);
    expect(sel.selected[0].propId).toBe("3"); // EXACT_LINE sorts first
    expect(sel.selected.some((e) => e.propId === "2")).toBe(true);
    expect(sel.selected.some((e) => e.propId === "1")).toBe(false); // duplicate player removed
    expect(sel.sportCounts).toEqual({ NBA: 3, NFL: 2 });
    expect(hasTwoTeams(sel.selected)).toBe(true);
    expect(sel.economics?.ev).toBeGreaterThan(0);
  });

  it("swaps the last leg when all top-5 candidates belong to a single team", () => {
    const pool: CrossSportPrizePicksEdge[] = [
      edge({ propId: "1", playerName: "P1", team: "Lakers", flexValue: 1.09 }),
      edge({ propId: "2", playerName: "P2", team: "Lakers", flexValue: 1.08 }),
      edge({ propId: "3", playerName: "P3", team: "Lakers", flexValue: 1.07 }),
      edge({ propId: "4", playerName: "P4", team: "Lakers", flexValue: 1.06 }),
      edge({ propId: "5", playerName: "P5", team: "Lakers", flexValue: 1.05 }),
      edge({ propId: "6", playerName: "P6", team: "Celtics", flexValue: 1.03 }),
    ];
    const sel = selectBestFlexSlip(pool, 5);
    expect(sel.ready).toBe(true);
    expect(hasTwoTeams(sel.selected)).toBe(true);
    expect(sel.selected.some((e) => e.propId === "6")).toBe(true);
  });
});

describe("buildPrizePicksScorecard", () => {
  const FRESH = "2026-12-10T17:00:00Z";
  const AS_OF = new Date("2026-12-10T17:01:00Z");

  function snap(propType: string, quotes: RawQuote[], ppLine: number): string {
    const dated = quotes.map((q) => ({ ...q, lastUpdate: FRESH }));
    const { model, quotes: built } = buildConsensus(propType, dated, { asOf: AS_OF });
    const s: MarketSnapshot = {
      v: 2,
      source: "The Odds API",
      fetchedAt: FRESH,
      consensus: model ?? undefined,
      quotes: built.map((q) => ({ book: q.book, line: q.line, over: q.over, under: q.under, status: q.status, lastUpdate: q.lastUpdate })),
      venues: { prizepicks: ppLine },
    };
    return JSON.stringify(s);
  }

  it("replays scanner edges at fetch time and grades hit/miss/push/void against PrizePicks lines", () => {
    const assistsQuotes: RawQuote[] = [
      { book: "fanduel", line: 4.5, over: 105, under: -135 },
      { book: "draftkings", line: 4.5, over: 105, under: -135 },
      { book: "betmgm", line: 4.5, over: 105, under: -135 },
      { book: "betrivers", line: 3.5, over: -195, under: 155 },
    ];
    const md = snap("Assists", assistsQuotes, 4); // Scanner favors OVER 4

    const scorecard = buildPrizePicksScorecard([
      {
        id: "hit-1",
        date: "2026-12-10",
        sport: "NBA",
        playerName: "Stephen Curry",
        team: "Warriors",
        opponent: "Nuggets",
        propType: "Assists",
        line: 4.5,
        status: "hit",
        actualResult: 6,
        marketDataJson: md,
        placedReal: true,
      },
      {
        id: "push-1",
        date: "2026-12-13",
        sport: "NBA",
        playerName: "Julius Randle",
        team: "Nets",
        opponent: "Celtics",
        propType: "Assists",
        line: 4.5,
        status: "push",
        actualResult: 4,
        marketDataJson: md,
        placedReal: true,
      },
      {
        id: "miss-1",
        date: "2026-12-13",
        sport: "NBA",
        playerName: "Guard X",
        team: "Hawks",
        opponent: "Heat",
        propType: "Assists",
        line: 4.5,
        status: "miss",
        actualResult: 2,
        marketDataJson: md,
        placedReal: false,
      },
      {
        id: "void-1",
        date: "2026-12-13",
        sport: "NBA",
        playerName: "DNP Player",
        team: "Spurs",
        opponent: "Clippers",
        propType: "Assists",
        line: 4.5,
        status: "void",
        actualResult: null,
        marketDataJson: md,
        placedReal: false,
      },
    ]);

    expect(scorecard.overall.hits).toBe(1);
    expect(scorecard.overall.misses).toBe(1);
    expect(scorecard.overall.pushes).toBe(1);
    expect(scorecard.overall.voids).toBe(1);
    expect(scorecard.overall.decided).toBe(2);
    expect(scorecard.overall.hitRate).toBeCloseTo(50, 3);
    expect(scorecard.bySport).toHaveLength(1);
    expect(scorecard.bySport[0].label).toBe("NBA");
    expect(scorecard.byPlacement).toHaveLength(2);
  });
});
