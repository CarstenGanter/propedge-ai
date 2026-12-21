import { describe, expect, it } from "vitest";
import {
  computeCappedStake,
  decideSportWaveFetch,
  evaluateAutoScoutSlip,
  formatAutoScoutAlert,
  formatAutoScoutPassSummary,
  type UpcomingGameWindow,
} from "./autoScoutPlan";
import type { CrossSportPrizePicksEdge } from "./prizePicksFlexBuilder";

function makeEdge(overrides: Partial<CrossSportPrizePicksEdge> & { propId: string; playerName: string }): CrossSportPrizePicksEdge {
  return {
    team: "BOS",
    opponent: "NYK",
    sport: "NBA",
    date: "2026-12-20",
    gameStartTime: "2026-12-20T23:00:00.000Z",
    playerTeamId: "BOS",
    propType: "Points",
    prizePicksLine: 24.5,
    booksLine: 24.5,
    direction: "OVER",
    prob: 0.575,
    pPush: 0,
    value: 0.575 / 0.5493,
    flexValue: 0.575 / 0.5425,
    source: "EXACT_LINE",
    onBoard: true,
    ...overrides,
  };
}

describe("Auto-Scout Schedule Wave Planner", () => {
  const baseKickoff = Date.parse("2026-12-20T18:00:00.000Z"); // 12:00 PM CST
  const games: UpcomingGameWindow[] = [
    { sport: "NFL", eventId: "g1", label: "MIA@GB", commenceMs: baseKickoff },
    { sport: "NFL", eventId: "g2", label: "BAL@PIT", commenceMs: baseKickoff },
    { sport: "NFL", eventId: "g3", label: "DAL@LAR", commenceMs: baseKickoff + 205 * 60_000 },
  ];

  it("waits when kickoff is > 65 min away and triggers cleanly inside 25–65 min window", () => {
    const tooEarly = decideSportWaveFetch({
      sport: "NFL",
      slateDate: "2026-12-20",
      games,
      nowMs: baseKickoff - 90 * 60_000,
      fetchedWaveKeys: new Set(),
    });
    expect(tooEarly.shouldFetch).toBe(false);

    const sweetSpot = decideSportWaveFetch({
      sport: "NFL",
      slateDate: "2026-12-20",
      games,
      nowMs: baseKickoff - 45 * 60_000,
      fetchedWaveKeys: new Set(),
    });
    expect(sweetSpot.shouldFetch).toBe(true);
    expect(sweetSpot.gamesInWave).toBe(2);
    expect(sweetSpot.waveKey).toBe("NFL:2026-12-20:18");

    // Once fetched, never double-fetches the same wave
    const deduped = decideSportWaveFetch({
      sport: "NFL",
      slateDate: "2026-12-20",
      games,
      nowMs: baseKickoff - 35 * 60_000,
      fetchedWaveKeys: new Set([sweetSpot.waveKey]),
    });
    expect(deduped.shouldFetch).toBe(false);

    // Inside < 25 min, refuses to fetch (too close to lock)
    const tooLate = decideSportWaveFetch({
      sport: "NFL",
      slateDate: "2026-12-20",
      games,
      nowMs: baseKickoff - 15 * 60_000,
      fetchedWaveKeys: new Set(),
    });
    expect(tooLate.shouldFetch).toBe(false);
  });
});

describe("Auto-Scout Stake Cap, Negative-Correlation Filter & Alert Formatting", () => {
  it("strictly caps Quarter-Kelly stakes at maxStake ($5) and returns $0 below minEv", () => {
    expect(
      computeCappedStake({ bankroll: 500, quarterKellyFraction: 0.05, ev: 0.15, maxStake: 5 }),
    ).toBe(5);
    expect(
      computeCappedStake({ bankroll: 40, quarterKellyFraction: 0.05, ev: 0.12, maxStake: 5 }),
    ).toBe(2);
    expect(
      computeCappedStake({ bankroll: 200, quarterKellyFraction: 0.02, ev: 0.01, maxStake: 5 }),
    ).toBe(0);
  });

  it("passes when fewer than 5 legs or EV is below +3%, and plays cleanly when 5+ sharp legs exist", () => {
    const tooFew = evaluateAutoScoutSlip({
      candidates: [
        makeEdge({ propId: "1", playerName: "Player 1", team: "BOS", opponent: "NYK", playerTeamId: "BOS" }),
        makeEdge({ propId: "2", playerName: "Player 2", team: "DEN", opponent: "LAL", playerTeamId: "DEN" }),
      ],
      bankroll: 100,
      maxStake: 5,
    });
    expect(tooFew.action).toBe("PASS");
    expect(tooFew.stake).toBe(0);

    const passMsg = formatAutoScoutPassSummary({
      fetchedSports: ["NBA"],
      fetchNotes: ["NBA fetched 180 props across 6 game(s)"],
      rec: tooFew,
      totalScannedProps: 180,
    });
    expect(passMsg.title).toContain("PASS (NBA)");
    expect(passMsg.body).toContain("Player 1");

    const sharpFive: CrossSportPrizePicksEdge[] = [
      makeEdge({ propId: "1", playerName: "Jayson Tatum", team: "BOS", opponent: "NYK", playerTeamId: "BOS", prob: 0.58 }),
      makeEdge({ propId: "2", playerName: "Nikola Jokic", team: "DEN", opponent: "LAL", playerTeamId: "DEN", prob: 0.575 }),
      makeEdge({ propId: "3", playerName: "Shai Gilgeous-Alexander", team: "OKC", opponent: "ATL", playerTeamId: "OKC", prob: 0.57 }),
      makeEdge({ propId: "4", playerName: "Bijan Robinson", sport: "NFL", propType: "Rushing Yards", team: "ATL", opponent: "WSH", playerTeamId: "ATL", prob: 0.575 }),
      makeEdge({ propId: "5", playerName: "Ja'Marr Chase", sport: "NFL", propType: "Receiving Yards", team: "CIN", opponent: "CAR", playerTeamId: "CIN", prob: 0.57 }),
    ];

    const play = evaluateAutoScoutSlip({
      candidates: sharpFive,
      bankroll: 100,
      maxStake: 5,
    });
    expect(play.action).toBe("PLAY");
    expect(play.stake).toBeGreaterThanOrEqual(1);
    expect(play.stake).toBeLessThanOrEqual(5);

    const msg = formatAutoScoutAlert({
      rec: play,
      shockNotes: ["Jalen Brunson (NYK) OUT — check Miles McBride"],
      appUrl: "http://localhost:3000/parlays",
    });
    expect(msg.title).toContain("5-Flex");
    expect(msg.body).toContain("Jayson Tatum");
    expect(msg.body).toContain("NBA Star-Out Shock:");
    expect(msg.body).toContain("no Goblins");
  });

  it("drops the weaker leg of a same-team negative-correlation pair when a clean replacement exists", () => {
    const pool: CrossSportPrizePicksEdge[] = [
      makeEdge({ propId: "1", playerName: "Jayson Tatum", team: "BOS", opponent: "NYK", playerTeamId: "BOS", propType: "Points", prob: 0.585 }),
      makeEdge({ propId: "2", playerName: "Jaylen Brown", team: "BOS", opponent: "NYK", playerTeamId: "BOS", propType: "Points", prob: 0.575 }),
      makeEdge({ propId: "3", playerName: "Nikola Jokic", team: "DEN", opponent: "LAL", playerTeamId: "DEN", propType: "Rebounds", prob: 0.57 }),
      makeEdge({ propId: "4", playerName: "Shai Gilgeous-Alexander", team: "OKC", opponent: "ATL", playerTeamId: "OKC", propType: "Points", prob: 0.57 }),
      makeEdge({ propId: "5", playerName: "Bijan Robinson", sport: "NFL", team: "ATL", opponent: "WSH", playerTeamId: "ATL", propType: "Rushing Yards", prob: 0.57 }),
      makeEdge({ propId: "6", playerName: "Ja'Marr Chase", sport: "NFL", team: "CIN", opponent: "CAR", playerTeamId: "CIN", propType: "Receiving Yards", prob: 0.565 }),
    ];

    const rec = evaluateAutoScoutSlip({ candidates: pool, bankroll: 100, maxStake: 5 });
    expect(rec.action).toBe("PLAY");
    expect(rec.correlationNotes.some((n) => n.kind === "negative")).toBe(false);
    // Kept Tatum (58.5%), dropped Jaylen Brown (57.5%), brought in Ja'Marr Chase!
    expect(rec.selection.selected.map((e) => e.playerName)).toContain("Jayson Tatum");
    expect(rec.selection.selected.map((e) => e.playerName)).not.toContain("Jaylen Brown");
    expect(rec.selection.selected.map((e) => e.playerName)).toContain("Ja'Marr Chase");
  });
});
