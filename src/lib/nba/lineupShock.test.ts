import { describe, expect, it } from "vitest";
import { classifyNbaStarTier, detectNbaLineupShocks, type NbaPlayerBaseline } from "./lineupShock";
import type { NbaGame } from "./schedule";
import type { PlayerInjuryEntry } from "@/lib/providers/live/espnInjuries";

const NOW = new Date("2026-12-15T23:15:00Z"); // 45 min before 7:00 PM ET tip

function game(overrides: Partial<NbaGame> & { eventId: string }): NbaGame {
  return {
    tipoffISO: "2026-12-16T00:00:00Z",
    home: { id: "1", name: "Golden State Warriors", abbr: "GS", score: null },
    away: { id: "2", name: "New York Knicks", abbr: "NY", score: null },
    venue: "Chase Center",
    spreadText: "GS -2.5",
    overUnder: 228.5,
    completed: false,
    statusText: "7:00 PM EST",
    ...overrides,
  };
}

const baselines: NbaPlayerBaseline[] = [
  { playerName: "Stephen Curry", teamName: "Golden State Warriors", ptsLine: 25.5, rebLine: 4.5, astLine: 5.5, praLine: 35.5 },
  { playerName: "Brandin Podziemski", teamName: "Golden State Warriors", ptsLine: 13.5, rebLine: 5.5, astLine: 4.5, praLine: 23.5 },
  { playerName: "Jonathan Kuminga", teamName: "Golden State Warriors", ptsLine: 16.5, rebLine: 5.5, astLine: 2.5, praLine: 24.5 },
  { playerName: "Bench Guard", teamName: "Golden State Warriors", ptsLine: 5.5, rebLine: 1.5, astLine: 1.5, praLine: 8.5 },
  { playerName: "Jalen Brunson", teamName: "New York Knicks", ptsLine: 26.5, rebLine: 3.5, astLine: 7.5, praLine: 37.5 },
  { playerName: "Mikal Bridges", teamName: "New York Knicks", ptsLine: 17.5, rebLine: 3.5, astLine: 3.5, praLine: 24.5 },
];

describe("classifyNbaStarTier", () => {
  it("separates stars, starters, and rotation players from stored prop baselines", () => {
    expect(classifyNbaStarTier(baselines[0])).toBe("star");
    expect(classifyNbaStarTier(baselines[1])).toBe("starter");
    expect(classifyNbaStarTier(baselines[3])).toBe("rotation");
    expect(classifyNbaStarTier(undefined)).toBe("rotation");
  });
});

describe("detectNbaLineupShocks", () => {
  it("flags a star downgraded from questionable -> out as HOT, lists active teammates, and tracks post-news fetch state", () => {
    const injuries: PlayerInjuryEntry[] = [
      { playerName: "Stephen Curry", status: "out", detail: "Stephen Curry (PG) — Out (Knee)", teamName: "Golden State Warriors", position: "PG" },
      { playerName: "Bench Guard", status: "out", detail: "Bench Guard — Out", teamName: "Golden State Warriors", position: "SG" },
    ];
    const alerts = detectNbaLineupShocks({
      date: "2026-12-15",
      games: [game({ eventId: "g1" })],
      injuries,
      flips: [
        {
          eventId: "g1",
          team: "Golden State Warriors",
          playerName: "Stephen Curry",
          fromStatus: "questionable",
          toStatus: "out",
          detectedAtISO: "2026-12-15T23:00:00Z", // 15 min ago
        },
      ],
      baselines,
      lastFetchedByEvent: new Map([["g1", "2026-12-15T20:00:00Z"]]), // fetched BEFORE flip
      now: NOW,
    });

    expect(alerts).toHaveLength(1);
    const a = alerts[0];
    expect(a.urgency).toBe("hot");
    expect(a.players[0].playerName).toBe("Stephen Curry");
    expect(a.players[0].tier).toBe("star");
    expect(a.players[0].freshFlip).toBe(true);
    expect(a.players[0].minutesSinceFlip).toBe(15);
    expect(a.fetchedAfterFlip).toBe(false);
    // Active Warriors teammates show up as usage boost beneficiaries; Curry & Bench Guard are excluded
    expect(a.beneficiaries.map((b) => b.playerName)).toEqual(["Jonathan Kuminga", "Brandin Podziemski"]);
  });

  it("marks fetchedAfterFlip true once the game is sniped after the injury flip", () => {
    const alerts = detectNbaLineupShocks({
      date: "2026-12-15",
      games: [game({ eventId: "g1" })],
      injuries: [
        { playerName: "Stephen Curry", status: "out", detail: "Out", teamName: "Golden State Warriors", position: "PG" },
      ],
      flips: [
        {
          eventId: "g1",
          team: "Golden State Warriors",
          playerName: "Stephen Curry",
          fromStatus: "questionable",
          toStatus: "out",
          detectedAtISO: "2026-12-15T23:00:00Z",
        },
      ],
      baselines,
      lastFetchedByEvent: new Map([["g1", "2026-12-15T23:08:00Z"]]),
      now: NOW,
    });
    expect(alerts[0].fetchedAfterFlip).toBe(true);
  });

  it("sorts HOT late scratches ahead of STAR OUT and STAR GTD WATCH, ignoring quiet rotation-only outs", () => {
    const gHot = game({ eventId: "g-hot" });
    const gGtd = game({
      eventId: "g-gtd",
      home: { id: "3", name: "Boston Celtics", abbr: "BOS", score: null },
      away: { id: "2", name: "New York Knicks", abbr: "NY", score: null },
    });
    const gQuiet = game({
      eventId: "g-quiet",
      home: { id: "4", name: "Detroit Pistons", abbr: "DET", score: null },
      away: { id: "5", name: "Chicago Bulls", abbr: "CHI", score: null },
    });

    const alerts = detectNbaLineupShocks({
      date: "2026-12-15",
      games: [gQuiet, gGtd, gHot],
      injuries: [
        { playerName: "Stephen Curry", status: "out", detail: "Out", teamName: "Golden State Warriors" },
        { playerName: "Jalen Brunson", status: "questionable", detail: "GTD", teamName: "New York Knicks" },
        { playerName: "Deep Bench Guy", status: "out", detail: "Out", teamName: "Detroit Pistons" },
      ],
      flips: [
        {
          eventId: "g-hot",
          team: "Golden State Warriors",
          playerName: "Stephen Curry",
          fromStatus: "questionable",
          toStatus: "out",
          detectedAtISO: "2026-12-15T23:05:00Z",
        },
      ],
      baselines,
      lastFetchedByEvent: new Map(),
      now: NOW,
    });

    expect(alerts.map((a) => `${a.eventId}:${a.urgency}`)).toEqual(["g-hot:hot", "g-gtd:gtd_watch"]);
  });

  it("does not trigger a fake HOT alert on a cleared -> out feed flap for a rotation player", () => {
    const alerts = detectNbaLineupShocks({
      date: "2026-12-15",
      games: [game({ eventId: "g1" })],
      injuries: [
        { playerName: "Bench Guard", status: "out", detail: "Out", teamName: "Golden State Warriors", position: "SG" },
      ],
      flips: [
        {
          eventId: "g1",
          team: "Golden State Warriors",
          playerName: "Bench Guard",
          fromStatus: "cleared",
          toStatus: "out",
          detectedAtISO: "2026-12-15T23:05:00Z",
        },
      ],
      baselines,
      lastFetchedByEvent: new Map(),
      now: NOW,
    });
    expect(alerts).toEqual([]);
  });
});
