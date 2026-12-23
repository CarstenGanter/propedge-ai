import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createIsolatedDb } from "@/test/isolatedDb";

vi.mock("server-only", () => ({}));

// A fresh migrated SQLite file, never prisma/dev.db.
createIsolatedDb();
const { prisma } = await import("@/lib/db/client");
const { runSportClosings } = await import("./sportClosings");

const NOW = new Date("2026-12-23T00:45:00Z");
const START = "2026-12-23T01:00:00.000Z";

const event = (home: string, away: string, startsAt = START) => ({
  eventID: `${away}@${home}`, status: { startsAt }, teams: { home: { names: { long: home } }, away: { names: { long: away } } },
  players: { P1: { name: "Kirill Kaprizov" } },
  odds: Object.fromEntries(
    [["over", "-150"], ["under", "120"]].map(([sideID, odds]) => [
      sideID,
      {
        statID: "shots_onGoal", statEntityID: "P1", periodID: "game", betTypeID: "ou", sideID,
        byBookmaker: Object.fromEntries(["fanduel", "draftkings", "caesars"].map((b) => [b, { odds, overUnder: "3.5", available: true }])),
      },
    ]),
  ),
});

let requests: URL[] = [];
function serve(data: unknown[], ok = true) {
  vi.stubGlobal("fetch", async (url: string) => {
    requests.push(new URL(url));
    return { ok, status: ok ? 200 : 429, headers: new Headers(), json: async () => ({ success: ok, data }), text: async () => "limit reached" };
  });
}

const prop = (over: Record<string, unknown> = {}) =>
  prisma.playerProp.create({
    data: {
      date: "2026-12-22", sport: "NHL", league: "NHL", playerName: "Kirill Kaprizov", team: "Minnesota Wild", opponent: "Los Angeles Kings",
      gameStartTime: new Date(START), propType: "Shots on Goal", line: 3.5, direction: "OVER", source: "The Odds API", ...over,
    },
  });

describe("runSportClosings", () => {
  beforeEach(() => {
    requests = [];
    vi.stubEnv("SPORTSGAMEODDS_API_KEY", "test-key");
    vi.stubEnv("THE_ODDS_API_KEY", "paid-key");
  });
  afterEach(async () => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    await prisma.pick.deleteMany();
    await prisma.playerProp.deleteMany();
    await prisma.oddsQuote.deleteMany();
    await prisma.providerCache.deleteMany();
  });
  afterAll(async () => prisma.$disconnect());

  it("stores closing quotes for a game about to start, and closes its pending pick", async () => {
    const p = await prop();
    const pick = await prisma.pick.create({
      data: { playerPropId: p.id, date: p.date, confidenceScore: 55, edgeScore: 1, riskLevel: "Low", rank: 1, recommendedStake: 0, reasoningSummary: "", deepDiveAnalysis: "" },
    });
    serve([event("Minnesota Wild", "Los Angeles Kings"), event("Dallas Stars", "Calgary Flames")]);
    expect(await runSportClosings("test", NOW)).toContain("stored 3 quote(s) for 1 of 1 game(s), 1 pick(s) closed");
    const quotes = await prisma.oddsQuote.findMany();
    expect(new Set(quotes.map((q) => `${q.fetchKind} ${q.homeTeam}`))).toEqual(new Set(["closing Minnesota Wild"]));
    expect((await prisma.pick.findUniqueOrThrow({ where: { id: pick.id } })).closingProb).toBeGreaterThan(0.5);
    // Only the free feed was asked, and only for games that have not started.
    expect(requests.map((u) => u.host)).toEqual(["api.sportsgameodds.com"]);
    expect(requests[0].searchParams.get("started")).toBe("false");
  });

  it("asks once per game", async () => {
    await prop();
    serve([event("Minnesota Wild", "Los Angeles Kings")]);
    await runSportClosings("test", NOW);
    expect(await runSportClosings("test", new Date(NOW.getTime() + 5 * 60_000))).toContain("skip");
    expect(requests).toHaveLength(1);
  });

  it("asks nothing for games outside the window, NFL games, or a game already under way", async () => {
    await prop({ gameStartTime: new Date("2026-12-23T03:00:00Z") });
    await prop({ gameStartTime: new Date("2026-12-23T00:30:00Z") });
    await prop({ sport: "NFL", league: "NFL" });
    serve([]);
    expect(await runSportClosings("test", NOW)).toContain("skip");
    expect(requests).toHaveLength(0);
  });

  it("reports a failed fetch, buys nothing instead, and tries again next time", async () => {
    await prop();
    serve([], false);
    expect(await runSportClosings("test", NOW)).toContain("FAILED NHL: SportsGameOdds HTTP 429");
    expect(requests.every((u) => u.host === "api.sportsgameodds.com")).toBe(true);
    serve([event("Minnesota Wild", "Los Angeles Kings")]);
    expect(await runSportClosings("test", NOW)).toContain("stored 3 quote(s)");
  });
});
