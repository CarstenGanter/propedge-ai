import { describe, expect, it } from "vitest";
import { parseSportsGameOddsEvents, type SgoEvent, type SgoOddEntry } from "./sportsGameOdds";

describe("SportsGameOdds NHL stats", () => {
  it("reads shots, goals, points and saves from the feed's own stat IDs", () => {
    const side = (statID: string, sideID: string): SgoOddEntry => ({
      statID, statEntityID: "NICK_SUZUKI_1_NHL", periodID: "game", betTypeID: "ou", sideID,
      byBookmaker: { fanduel: { odds: "-110", overUnder: "2.5", available: true } },
    });
    const ids = ["shots_onGoal", "points", "goals+assists", "assists", "goalie_saves"];
    const event: SgoEvent = {
      eventID: "e", status: { startsAt: "2026-12-23T00:00:00Z" },
      teams: { home: { names: { long: "Columbus Blue Jackets" } }, away: { names: { long: "Montréal Canadiens" } } },
      players: { NICK_SUZUKI_1_NHL: { name: "Nick Suzuki" } },
      odds: Object.fromEntries(ids.flatMap((id) => ["over", "under"].map((s) => [`${id}-${s}`, side(id, s)]))),
    };
    expect(parseSportsGameOddsEvents([event], "NHL").props.map((p) => p.propType)).toEqual(["Shots on Goal", "Goals", "Points", "Assists", "Saves"]);
  });
});
