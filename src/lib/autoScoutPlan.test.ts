import { describe, expect, it } from "vitest";
import {
  alertBlockReason,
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
    lineGroups: 3,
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

  it("stakes a share of the bankroll there is: $0 once it is gone, never as if it were $25", () => {
    const stake = (bankroll: number) => computeCappedStake({ bankroll, quarterKellyFraction: 0.08, ev: 0.15, maxStake: 5 });
    expect(stake(-14.92)).toBe(0);
    expect(stake(0)).toBe(0);
    expect(stake(10)).toBe(1); // 0.08 x $10 is under the $1 minimum entry; sized off $25 it was $2
    expect(stake(50)).toBe(4);
  });

  it("passes on a good slip when the bankroll is negative, and says what to do about it", () => {
    const candidates = [1, 2, 3, 4, 5].map((i) =>
      makeEdge({ propId: `b${i}`, playerName: `P${i}`, team: `A${i}`, opponent: `B${i}`, playerTeamId: `A${i}`, prob: 0.6 }),
    );
    expect(evaluateAutoScoutSlip({ candidates, bankroll: 100, maxStake: 5 }).action).toBe("PLAY");
    const rec = evaluateAutoScoutSlip({ candidates, bankroll: -14.92, maxStake: 5 });
    expect(rec).toMatchObject({ action: "PASS", stake: 0 });
    expect(rec.reason).toContain("Bankroll is -$14.92");
    expect(rec.reason).toContain("Settings");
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
    expect(passMsg.body).toContain("Player 1 OVER 24.5 Points");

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

  it("evaluates Underdog 6-Flex (53.82% bar) with cross-sport NHL Shots on Goal + NBA + NFL filler legs", () => {
    const udPool: CrossSportPrizePicksEdge[] = [
      makeEdge({ propId: "u1", playerName: "Connor McDavid", sport: "NHL", propType: "Shots on Goal", team: "EDM", opponent: "CGY", playerTeamId: "EDM", prob: 0.575, venue: "underdog" }),
      makeEdge({ propId: "u2", playerName: "Auston Matthews", sport: "NHL", propType: "Shots on Goal", team: "TOR", opponent: "MTL", playerTeamId: "TOR", prob: 0.568, venue: "underdog" }),
      makeEdge({ propId: "u3", playerName: "Jayson Tatum", sport: "NBA", propType: "Points", team: "BOS", opponent: "NYK", playerTeamId: "BOS", prob: 0.546, venue: "underdog" }),
      makeEdge({ propId: "u4", playerName: "Nikola Jokic", sport: "NBA", propType: "Rebounds", team: "DEN", opponent: "LAL", playerTeamId: "DEN", prob: 0.545, venue: "underdog" }),
      makeEdge({ propId: "u5", playerName: "Bijan Robinson", sport: "NFL", propType: "Rushing Yards", team: "ATL", opponent: "WSH", playerTeamId: "ATL", prob: 0.544, venue: "underdog" }),
      makeEdge({ propId: "u6", playerName: "Ja'Marr Chase", sport: "NFL", propType: "Receiving Yards", team: "CIN", opponent: "CAR", playerTeamId: "CIN", prob: 0.542, venue: "underdog" }),
    ];

    // Even with 4 filler legs between 54.2%–54.6% (below old 55.34% per-leg bar!),
    // Underdog 6-Flex clears +3% total EV easily thanks to the 53.82% break-even bar.
    const rec = evaluateAutoScoutSlip({
      venue: "underdog",
      candidates: udPool,
      bankroll: 100,
      maxStake: 5,
    });
    expect(rec.venue).toBe("underdog");
    expect(rec.action).toBe("PLAY");
    expect(rec.selection.selected).toHaveLength(6);
    expect(rec.selection.economics!.ev).toBeGreaterThan(0.03);
    expect(rec.stake).toBeGreaterThanOrEqual(1);
    expect(rec.stake).toBeLessThanOrEqual(5);

    const msg = formatAutoScoutAlert({ rec, appUrl: "http://localhost:3000/parlays" });
    expect(msg.title).toContain("Underdog 6-Flex");
    expect(msg.body).toContain("OVER (Higher) 24.5");
    expect(msg.body).toContain("Connor McDavid (NHL)");
    expect(msg.body).toContain("standard 1.0x");
  });
});

describe("Auto-Scout only recommends legs the books actually priced", () => {
  const exact = (i: number, prob = 0.575) =>
    makeEdge({ propId: `e${i}`, playerName: `Exact ${i}`, team: `E${i}`, opponent: `X${i}`, playerTeamId: `E${i}`, prob });
  const curve = (i: number, prob = 0.62) =>
    makeEdge({ propId: `c${i}`, playerName: `Curve ${i}`, team: `C${i}`, opponent: `Y${i}`, playerTeamId: `C${i}`, prob, source: "CURVE" });

  it("passes on a slip of curve legs however large its modelled EV, on both venues", () => {
    for (const venue of ["prizepicks", "underdog"] as const) {
      const rec = evaluateAutoScoutSlip({ venue, candidates: [1, 2, 3, 4, 5, 6].map((i) => curve(i)), bankroll: 100, maxStake: 5 });
      expect(rec.action).toBe("PASS");
      expect(rec.stake).toBe(0);
      expect(rec.heldBackLegs).toBe(6);
      expect(rec.reason).toContain("6 leg(s) without 3 books at the line held back");
    }
  });

  it("never fills a slip out with a curve leg — 4 exact + 2 curve is a pass", () => {
    const rec = evaluateAutoScoutSlip({ candidates: [exact(1), exact(2), exact(3), exact(4), curve(1), curve(2)], bankroll: 100, maxStake: 5 });
    expect(rec.action).toBe("PASS");
    expect(rec.selection.selected.every((e) => e.source === "EXACT_LINE")).toBe(true);
  });

  it("still plays five exact legs, leaving stronger-looking curve legs out", () => {
    const rec = evaluateAutoScoutSlip({ candidates: [curve(1), curve(2), ...[1, 2, 3, 4, 5].map((i) => exact(i))], bankroll: 100, maxStake: 5 });
    expect(rec.action).toBe("PLAY");
    expect(rec.selection.selected).toHaveLength(5);
    expect(rec.selection.selected.some((e) => e.source === "CURVE")).toBe(false);
    expect(rec.heldBackLegs).toBe(2);
  });

  it("says in the PASS summary that legs were held back, not that none cleared the bar", () => {
    const rec = evaluateAutoScoutSlip({ candidates: [curve(1)], bankroll: 100, maxStake: 5 });
    const msg = formatAutoScoutPassSummary({ fetchedSports: ["NHL"], fetchNotes: [], rec, totalScannedProps: 10 });
    expect(msg.body).toContain("1 leg(s) without 3 books at the line held back");
    expect(msg.body).not.toContain("0 legs above");
  });
});

describe("alertBlockReason — the daily cap and near-duplicate slips", () => {
  const slip = (venue: string, ...ids: string[]) => `${venue}|${ids.map((id) => `${id}:UNDER:2`).join("|")}`;

  it("blocks the repeat that went out on 2026-12-21: the same slip with one leg swapped", () => {
    const first = slip("prizepicks", "a", "b", "c", "d", "e", "f");
    expect(alertBlockReason(first, [])).toBeNull();
    expect(alertBlockReason(slip("prizepicks", "b", "c", "d", "e", "f", "g"), [first])).toBe("5 of 6 legs already alerted today");
  });

  it("counts a leg as sent on the other venue, and at another line or side", () => {
    const sent = [slip("prizepicks", "a", "b", "c", "d", "e")];
    expect(alertBlockReason(slip("underdog", "a", "b", "c", "x", "y"), sent)).toMatch(/3 of 5 legs/);
    expect(alertBlockReason("underdog|a:OVER:2.5|b:OVER:2.5|c:OVER:2.5|x:OVER:1|y:OVER:1", sent)).toMatch(/3 of 5 legs/);
  });

  it("counts legs across every slip sent, but allows up to half to repeat", () => {
    const sent = [slip("prizepicks", "a", "b", "c", "d", "e"), slip("prizepicks", "f", "g", "h", "i", "j")];
    expect(alertBlockReason(slip("prizepicks", "a", "b", "f", "g", "x", "y"), sent, 9)).toMatch(/4 of 6 legs/);
    expect(alertBlockReason(slip("prizepicks", "a", "b", "f", "x", "y", "z"), sent, 9)).toBeNull();
  });

  it("stops at the daily limit, and at 0 sends none", () => {
    const sent = [slip("prizepicks", "a", "b", "c", "d", "e"), slip("prizepicks", "f", "g", "h", "i", "j")];
    expect(alertBlockReason(slip("prizepicks", "v", "w", "x", "y", "z"), sent)).toBe("daily limit of 2 alert(s) reached");
    expect(alertBlockReason(slip("prizepicks", "v", "w", "x", "y", "z"), [], 0)).toMatch(/daily limit of 0/);
  });
});
