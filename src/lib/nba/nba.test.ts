import { describe, expect, it } from "vitest";
import { NBA_DEFAULT_MARKETS, NBA_DEFAULT_MAX_GAMES, toNbaSlateDate } from "./slate";
import { marketKeysForPropTypes, oddsTargetFor } from "@/lib/providers/live/theOddsApi";
import { oddsTargetQuery, regionEquivalents } from "@/lib/providers/live/oddsBooks";
import { isCountProp, probPush, specFor } from "@/lib/analysis/propDistribution";

describe("toNbaSlateDate", () => {
  it("keeps late West Coast tipoffs (10:30 PM ET = next day UTC) on the Eastern game night", () => {
    // 2026-12-04 10:30 PM EST = 2026-12-05T03:30:00Z
    expect(toNbaSlateDate("2026-12-05T03:30:00Z")).toBe("2026-12-04");
    // 2026-12-04 7:00 PM EST = 2026-12-05T00:00:00Z
    expect(toNbaSlateDate("2026-12-05T00:00:00Z")).toBe("2026-12-04");
  });

  it("keeps afternoon matinee games on the same date", () => {
    // 2026-12-25 12:00 PM EST = 2026-12-25T17:00:00Z
    expect(toNbaSlateDate("2026-12-25T17:00:00Z")).toBe("2026-12-25");
  });
});

describe("NBA Odds API targeting and markets", () => {
  it("targets the 10-bookmaker pick'em list (incl. Underdog & PrizePicks) at 1-region cost", () => {
    const target = oddsTargetFor("basketball_nba");
    expect("bookmakers" in target).toBe(true);
    if ("bookmakers" in target) {
      expect(target.bookmakers).toContain("underdog");
      expect(target.bookmakers).toContain("prizepicks");
      expect(target.bookmakers).toContain("fanduel");
      expect(target.bookmakers).toContain("draftkings");
      expect(target.bookmakers.length).toBe(10);
    }
    expect(regionEquivalents(target)).toBe(1);
    expect(oddsTargetQuery(target)).toContain("underdog");
    expect(oddsTargetQuery(target)).toContain("prizepicks");
  });

  it("maps NBA default and combo prop types to Odds API market keys", () => {
    expect(NBA_DEFAULT_MARKETS).toEqual(["Points", "Rebounds", "Assists"]);
    expect(NBA_DEFAULT_MAX_GAMES).toBe(4);
    expect(
      marketKeysForPropTypes("NBA", [
        "Points",
        "Rebounds",
        "Assists",
        "Pts+Reb+Ast",
        "3-Pointers Made",
        "Steals+Blocks",
      ]),
    ).toEqual([
      "player_points",
      "player_rebounds",
      "player_assists",
      "player_points_rebounds_assists",
      "player_threes",
      "player_blocks_steals",
    ]);
  });

  it("treats NBA discrete stats as count props with nonzero whole-number push mass", () => {
    for (const prop of ["Points", "Rebounds", "Assists", "Pts+Reb+Ast", "3-Pointers Made", "Steals+Blocks"]) {
      expect(isCountProp(prop)).toBe(true);
    }
    const rebSpec = specFor("Rebounds", 4);
    expect(probPush(rebSpec, 4, 4)).toBeGreaterThan(0.1);
    expect(probPush(rebSpec, 4, 3.5)).toBe(0);
  });
});
