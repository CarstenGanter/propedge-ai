import { describe, expect, it } from "vitest";
import { PRIZEPICKS_FIVE_FLEX_BAR } from "@/lib/analysis/pickemMath";
import { PRIZEPICKS_FLEX_PAYOUTS, settlePrizePicksFlex } from "@/lib/settlement";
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
    pPush: 0,
    value: 0.57 / 0.549,
    flexValue: 0.57 / PRIZEPICKS_FIVE_FLEX_BAR,
    source: "CURVE",
    lineGroups: 0,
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
    const stake = recommendedFlexStake(25, res!.quarterKellyFraction);
    expect(stake).toBeGreaterThanOrEqual(1);
    expect(stake).toBeLessThanOrEqual(2.5);
  });

  it("returns null for unsupported leg counts (< 3)", () => {
    expect(prizePicksFlexSlipEV([0.58, 0.58])).toBeNull();
  });

  it("accounts for whole-number push reversion, dynamic 9x multipliers, 6-Flex advantage, and zero stake on EV <= 0", () => {
    const noPush = prizePicksFlexSlipEV(Array(5).fill({ prob: 0.555, pPush: 0 }))!;
    const withPush = prizePicksFlexSlipEV(Array(5).fill({ prob: 0.555, pPush: 0.2 }))!;
    const trimmed9x = prizePicksFlexSlipEV(Array(5).fill({ prob: 0.555, pPush: 0.2 }), { topMultiplier: 9 })!;
    const sixFlexPush = prizePicksFlexSlipEV(Array(6).fill({ prob: 0.555, pPush: 0.2 }))!;

    // Push reversion materially drags 5-Flex EV; 9x drags it further; 6-Flex resists 1-push reversion much better.
    expect(withPush.ev).toBeLessThan(noPush.ev - 0.04);
    expect(trimmed9x.ev).toBeLessThan(withPush.ev);
    expect(sixFlexPush.ev).toBeGreaterThan(withPush.ev + 0.02);

    // Negative EV must return $0 stake (never recommend betting on EV <= 0).
    const neg = prizePicksFlexSlipEV(Array(5).fill({ prob: 0.52, pPush: 0.15 }))!;
    expect(neg.ev).toBeLessThan(0);
    expect(neg.quarterKellyFraction).toBe(0);
    expect(recommendedFlexStake(25, neg.quarterKellyFraction)).toBe(0);
  });
});

describe("settlePrizePicksFlex — 3-Flex official payouts, dynamic 9x, and 1x break-even status", () => {
  it("uses official 3-Flex 3x / 1x payouts, settles 1x refund as void (0 profit), and honors 9x top multiplier", () => {
    expect(PRIZEPICKS_FLEX_PAYOUTS[3]).toEqual({ 3: 3, 2: 1 });
    const breakEven = settlePrizePicksFlex(10, ["hit", "hit", "miss"]);
    expect(breakEven).toMatchObject({ status: "void", payout: 10, profitLoss: 0 });

    const nineX = settlePrizePicksFlex(10, ["hit", "hit", "hit", "hit", "hit"], { topMultiplier: 9 });
    expect(nineX).toMatchObject({ status: "won", payout: 90, profitLoss: 80 });
  });
});

describe("recommendedFlexStake with little or no bankroll", () => {
  it("suggests nothing when the bankroll can't cover a $1 entry", () => {
    for (const bankroll of [-14.92, 0, 0.99, NaN]) expect(recommendedFlexStake(bankroll, 0.05)).toBe(0);
    expect(recommendedFlexStake(1, 0.05)).toBe(1);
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

  it("swaps the last leg when all top-5 candidates belong to a single team/game, and rejects mixed playerTeamId vs null in one game", () => {
    const sameGameMixed = [
      edge({ propId: "a", playerName: "Laker 1", team: "Lakers", opponent: "Celtics", playerTeamId: "13" }),
      edge({ propId: "b", playerName: "Laker 2", team: "Lakers", opponent: "Celtics", playerTeamId: null }),
    ];
    expect(hasTwoTeams(sameGameMixed)).toBe(false);

    const sameGameVerifiedOpponents = [
      edge({ propId: "a", playerName: "Laker 1", team: "Lakers", opponent: "Celtics", playerTeamId: "13" }),
      edge({ propId: "b", playerName: "Celtic 1", team: "Lakers", opponent: "Celtics", playerTeamId: "2" }),
    ];
    expect(hasTwoTeams(sameGameVerifiedOpponents)).toBe(true);

    const pool: CrossSportPrizePicksEdge[] = [
      edge({ propId: "1", playerName: "P1", team: "Lakers", opponent: "Heat", flexValue: 1.09 }),
      edge({ propId: "2", playerName: "P2", team: "Lakers", opponent: "Heat", flexValue: 1.08 }),
      edge({ propId: "3", playerName: "P3", team: "Lakers", opponent: "Heat", flexValue: 1.07 }),
      edge({ propId: "4", playerName: "P4", team: "Lakers", opponent: "Heat", flexValue: 1.06 }),
      edge({ propId: "5", playerName: "P5", team: "Lakers", opponent: "Heat", flexValue: 1.05 }),
      edge({ propId: "6", playerName: "P6", team: "Celtics", opponent: "Knicks", flexValue: 1.03 }),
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
