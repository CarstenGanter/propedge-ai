import { describe, expect, it } from "vitest";
import { additiveDevig, buildConsensus, worstCaseDevig } from "./marketConsensus";
import { bestPrizePicksSide } from "./venues";
import { profileFor } from "./bookProfiles";
import {
  PRIZEPICKS_SIX_FLEX_BAR,
  PRIZEPICKS_THREE_POWER_BAR,
  UNDERDOG_FLEX_PAYOUTS,
  UNDERDOG_SIX_FLEX_BAR,
} from "./pickemMath";
import { PRIZEPICKS_FLEX_PAYOUTS } from "@/lib/settlement";
import {
  detectFlexCorrelationWarnings,
  prizePicksFlexSlipEV,
  type CrossSportPrizePicksEdge,
} from "@/lib/prizePicksFlexBuilder";
import {
  compareProtectedPlayStrategies,
  compareTacoPairings,
  evaluateProtectedPlay,
} from "./promoMath";
import { parseSportsGameOddsEvents, type SgoEvent } from "@/lib/providers/live/sportsGameOdds";
import {
  parsePrizePicksProjections,
  type PrizePicksRawPayload,
} from "@/lib/providers/live/prizePicksPublic";

describe("Sprint C — Worst-Case Devig & Sharp Exchange Book Profiles", () => {
  it("computes conservative worst-case devig across Multiplicative, Additive, and Power", () => {
    // Symmetric -110 / -110 should give 50% across all three methods
    const sym = worstCaseDevig(-110, -110);
    expect(sym.over).toBeCloseTo(0.5, 4);
    expect(sym.under).toBeCloseTo(0.5, 4);
    expect(sym.widthCents).toBe(20);

    // Heavily juiced favorite -180 / +140: worst-case over must be <= min(mult, add, power)
    const skewed = worstCaseDevig(-180, 140);
    expect(skewed.over).toBeLessThanOrEqual(skewed.multOver + 1e-12);
    expect(skewed.over).toBeLessThanOrEqual(skewed.addOver + 1e-12);
    expect(skewed.over).toBeLessThanOrEqual(skewed.powerOver + 1e-12);
    expect(skewed.under).toBeLessThanOrEqual(1 - skewed.multOver + 1e-12);
    expect(skewed.under).toBeLessThanOrEqual(1 - skewed.addOver + 1e-12);
    expect(skewed.under).toBeLessThanOrEqual(1 - skewed.powerOver + 1e-12);
    // Conservative sum is < 1 when skewed
    expect(skewed.over + skewed.under).toBeLessThan(1);
    expect(skewed.widthCents).toBe(40);
    expect(additiveDevig(-180, 140)).toBeCloseTo(skewed.addOver, 6);
  });

  it("assigns sharp weights to exchanges/Pinnacle and excludes new DFS venues from consensus", () => {
    expect(profileFor("novig").role).toBe("sportsbook");
    expect(profileFor("novig").weight).toBeGreaterThan(1.0);
    expect(profileFor("prophetx").role).toBe("sportsbook");
    expect(profileFor("pinnacle").role).toBe("sportsbook");

    for (const dfs of ["sleeper", "chalkboard", "betr", "prizepicks", "underdog"]) {
      const p = profileFor(dfs);
      expect(p.role).toBe("dfs");
      expect(p.weight).toBe(0);
    }
  });
});

describe("Sprint C — 6-Flex Payout Bars & Correlation Guard", () => {
  it("matches exact break-even bars for Underdog 6-Flex (53.82%), PP 6-Flex (54.21%), and PP 3-Power (55.03%)", () => {
    const ud6 = prizePicksFlexSlipEV(Array(6).fill(UNDERDOG_SIX_FLEX_BAR), {
      payoutTable: UNDERDOG_FLEX_PAYOUTS,
    });
    expect(ud6).not.toBeNull();
    expect(ud6!.ev).toBeCloseTo(0, 3);
    expect(UNDERDOG_SIX_FLEX_BAR).toBeCloseTo(0.5382, 4);

    const pp6 = prizePicksFlexSlipEV(Array(6).fill(PRIZEPICKS_SIX_FLEX_BAR), {
      payoutTable: PRIZEPICKS_FLEX_PAYOUTS,
    });
    expect(pp6).not.toBeNull();
    expect(pp6!.ev).toBeCloseTo(0, 3);
    expect(PRIZEPICKS_SIX_FLEX_BAR).toBeCloseTo(0.5421, 4);

    expect(PRIZEPICKS_THREE_POWER_BAR).toBeCloseTo(Math.pow(1 / 6, 1 / 3), 6);
    expect(PRIZEPICKS_THREE_POWER_BAR).toBeCloseTo(0.5503, 4);
  });

  it("flags same-team competing volume pairs and highlights positive playmaker+scorer stacks", () => {
    const makeEdge = (
      id: string,
      playerName: string,
      team: string,
      opponent: string,
      propType: string,
      direction: "OVER" | "UNDER",
      playerTeamId: string,
    ): CrossSportPrizePicksEdge => ({
      propId: id,
      playerName,
      team,
      opponent,
      sport: "NBA",
      date: "2026-12-15",
      gameStartTime: null,
      playerTeamId,
      propType,
      prizePicksLine: 20.5,
      booksLine: 20.5,
      direction,
      prob: 0.57,
      pPush: 0,
      value: 0.57 / 0.5493,
      flexValue: 0.57 / 0.5425,
      source: "EXACT_LINE",
      lineGroups: 3,
      onBoard: true,
    });

    const negWarnings = detectFlexCorrelationWarnings([
      makeEdge("1", "Jayson Tatum", "BOS", "NYK", "Points", "OVER", "BOS"),
      makeEdge("2", "Jaylen Brown", "BOS", "NYK", "Points", "OVER", "BOS"),
    ]);
    expect(negWarnings.some((w) => w.kind === "negative")).toBe(true);

    const posWarnings = detectFlexCorrelationWarnings([
      makeEdge("3", "Tyrese Haliburton", "IND", "MIL", "Assists", "OVER", "IND"),
      makeEdge("4", "Pascal Siakam", "IND", "MIL", "Points", "OVER", "IND"),
    ]);
    expect(posWarnings.some((w) => w.kind === "positive")).toBe(true);

    const clean = detectFlexCorrelationWarnings([
      makeEdge("5", "Nikola Jokic", "DEN", "LAL", "Rebounds", "OVER", "DEN"),
      makeEdge("6", "Shai Gilgeous-Alexander", "OKC", "DAL", "Points", "OVER", "OKC"),
    ]);
    expect(clean).toHaveLength(0);
  });
});

describe("Sprint C — Promo Math (Taco Tuesday / Free Square & Flex Friday)", () => {
  it("computes exact EV for Taco Tuesday pairings and identifies the best structure", () => {
    const options = compareTacoPairings({
      promoWinProb: 0.85,
      companionWinProb: 0.555,
      companionProbs: [0.565, 0.56, 0.555, 0.55, 0.548],
      stake: 20,
      platform: "prizepicks",
    });
    expect(options.length).toBeGreaterThanOrEqual(4);
    const best = options.find((o) => o.best)!;
    expect(best).toBeDefined();
    expect(best.ev).toBeGreaterThan(0.25);
    expect(best.dollarEv).toBeGreaterThan(5);
  });

  it("proves high-variance Power protected plays dominate conservative Flex plays on Flex Friday", () => {
    const power6 = evaluateProtectedPlay({
      id: "6-power",
      label: "6-Pick Power",
      subtitle: "37.5x",
      legProbs: Array(6).fill(0.54),
      payouts: { 6: 37.5 },
      stake: 20,
      bonusConversionRate: 0.6,
    });
    const flex5 = evaluateProtectedPlay({
      id: "5-flex",
      label: "5-Pick Flex",
      subtitle: "10x/2x/0.4x",
      legProbs: Array(5).fill(0.54),
      payouts: PRIZEPICKS_FLEX_PAYOUTS[5],
      stake: 20,
      bonusConversionRate: 0.6,
    });
    expect(power6.evProtected).toBeGreaterThan(flex5.evProtected);
    expect(power6.dollarEvProtected).toBeGreaterThan(0);

    const comparison = compareProtectedPlayStrategies({
      sharpLegProb: 0.545,
      stake: 20,
      bonusConversionRate: 0.6,
    });
    expect(comparison.length).toBe(4);
    const best = comparison.find((r) => r.best)!;
    expect(best.label).toContain("Power");
  });
});

describe("Sprint C — $0 Data Sources (SportsGameOdds v2 & PrizePicks Public Parser)", () => {
  it("parses SportsGameOdds v2 player props with sharp books and DFS venues", () => {
    const sampleEvent: SgoEvent = {
      eventID: "evt-nba-1",
      leagueID: "NBA",
      status: { startsAt: "2026-12-15T00:30:00.000Z" },
      teams: {
        home: { names: { long: "Boston Celtics" } },
        away: { names: { long: "New York Knicks" } },
      },
      players: {
        JAYSON_TATUM_1_NBA: { name: "Jayson Tatum" },
      },
      odds: {
        "points-JAYSON_TATUM_1_NBA-game-ou-over": {
          statID: "points",
          statEntityID: "JAYSON_TATUM_1_NBA",
          periodID: "game",
          betTypeID: "ou",
          sideID: "over",
          byBookmaker: {
            pinnacle: { odds: "-132", overUnder: "27.5", available: true },
            novig: { odds: "-128", overUnder: "27.5", available: true },
            fanduel: { odds: "-135", overUnder: "27.5", available: true },
            draftkings: { odds: "-130", overUnder: "27.5", available: true },
            prizepicks: { odds: "-119", overUnder: "26.5", available: true },
            underdog: { odds: "-120", overUnder: "27.5", available: true },
          },
        },
        "points-JAYSON_TATUM_1_NBA-game-ou-under": {
          statID: "points",
          statEntityID: "JAYSON_TATUM_1_NBA",
          periodID: "game",
          betTypeID: "ou",
          sideID: "under",
          byBookmaker: {
            pinnacle: { odds: "+104", overUnder: "27.5", available: true },
            novig: { odds: "+108", overUnder: "27.5", available: true },
            fanduel: { odds: "+102", overUnder: "27.5", available: true },
            draftkings: { odds: "+100", overUnder: "27.5", available: true },
          },
        },
      },
    };

    const parsed = parseSportsGameOddsEvents([sampleEvent], "NBA");
    expect(parsed.props).toHaveLength(1);
    const prop = parsed.props[0];
    expect(prop.playerName).toBe("Jayson Tatum");
    expect(prop.propType).toBe("Points");
    expect(prop.direction).toBe("OVER");
    expect(prop.line).toBe(27.5);
    expect(prop.noVigProbOver).toBeGreaterThanOrEqual(0.54);
    expect(prop.venues?.prizepicks).toBe(26.5);
    expect(prop.venues?.underdog).toBe(27.5);
    expect(prop.bookCount).toBe(4);
  });

  it("filters Goblins, separates Demons, and flags Taco promos from PrizePicks public JSON", () => {
    const payload: PrizePicksRawPayload = {
      included: [
        { id: "p1", type: "new_player", attributes: { display_name: "Jayson Tatum", team: "BOS", position: "F" } },
        { id: "p2", type: "new_player", attributes: { display_name: "Jalen Brunson", team: "NYK", position: "G" } },
      ],
      data: [
        {
          id: "proj-std",
          type: "projection",
          attributes: { stat_type: "Points", line_score: 26.5, odds_type: "standard", status: "pre_game" },
          relationships: { new_player: { data: { id: "p1" } } },
        },
        {
          id: "proj-goblin",
          type: "projection",
          attributes: { stat_type: "Points", line_score: 22.5, odds_type: "goblin", status: "pre_game" },
          relationships: { new_player: { data: { id: "p1" } } },
        },
        {
          id: "proj-demon",
          type: "projection",
          attributes: { stat_type: "Points", line_score: 32.5, odds_type: "demon", status: "pre_game" },
          relationships: { new_player: { data: { id: "p1" } } },
        },
        {
          id: "proj-taco",
          type: "projection",
          attributes: {
            stat_type: "Points",
            line_score: 25.5,
            flash_sale_line_score: 19.5,
            odds_type: "standard",
            is_promo: true,
            status: "pre_game",
          },
          relationships: { new_player: { data: { id: "p2" } } },
        },
      ],
    };

    const board = parsePrizePicksProjections(payload, "NBA");
    expect(board.standard).toHaveLength(1);
    expect(board.standard[0].playerName).toBe("Jayson Tatum");
    expect(board.standard[0].line).toBe(26.5);
    expect(board.filteredGoblinCount).toBe(1);
    expect(board.demons).toHaveLength(1);
    expect(board.demons[0].line).toBe(32.5);
    expect(board.promos).toHaveLength(1);
    expect(board.promos[0].playerName).toBe("Jalen Brunson");
    expect(board.promos[0].line).toBe(19.5);
    expect(board.promos[0].originalLine).toBe(25.5);
  });

  it("models NHL Shots on Goal as a discrete count prop with non-zero whole-number push probability", () => {
    const { model } = buildConsensus("Shots on Goal", [
      { book: "fanduel", line: 1.5, over: -155, under: 120 },
      { book: "draftkings", line: 1.5, over: -155, under: 120 },
      { book: "betmgm", line: 1.5, over: -150, under: 115 },
    ]);
    expect(model).not.toBeNull();
    const best = bestPrizePicksSide(model!, 2);
    // Whole-number line 2 Shots on Goal must carry ~20-35% push mass, never 0%
    expect(best.read.pPush).toBeGreaterThan(0.2);
    expect(best.read.pPush).toBeLessThan(0.35);
    expect(best.read.probAtVenue).toBeLessThan(0.6);
  });
});
