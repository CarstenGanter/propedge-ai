import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { createIsolatedDb } from "@/test/isolatedDb";

vi.mock("server-only", () => ({}));

// A fresh migrated SQLite file, never prisma/dev.db.
createIsolatedDb();
const { prisma } = await import("@/lib/db/client");
const { gradeLine, gradeSportProps } = await import("./gradeSportProps");

const NOW = new Date("2026-12-22T12:00:00Z");
const row = (displayName: string, stats: string[], didNotPlay = false) => ({ athlete: { displayName }, stats, didNotPlay });

/** ESPN's NHL summary shape, cut to the fields the grader reads. */
const nhlGame = (over: { completed?: boolean; teams?: string[] } = {}) => ({
  header: {
    competitions: [{
      status: { type: { completed: over.completed ?? true } },
      competitors: (over.teams ?? ["Chicago Blackhawks", "Ottawa Senators"]).map((displayName) => ({ team: { displayName } })),
    }],
  },
  boxscore: { players: [{ statistics: [{ keys: ["timeOnIce", "shotsTotal", "shootoutGoals"], athletes: [
    row("Drake Batherson", ["16:57", "4", "0"]), row("Tim Stutzle", ["19:00", "2", "1"]), row("Nick Cousins", ["0:00", "0", "0"]),
  ] }] }] },
});

let requests: string[] = [];
function serve(games: Record<string, unknown>) {
  requests = [];
  vi.stubGlobal("fetch", async (url: string) => {
    requests.push(url);
    const id = /event=(\d+)/.exec(url)?.[1] ?? "";
    return games[id] ? { ok: true, json: async () => games[id] } : { ok: false };
  });
}

const prop = (playerName: string, over: Record<string, unknown> = {}) =>
  prisma.playerProp.create({
    data: {
      date: "2026-12-21", sport: "NHL", league: "NHL", playerName, team: "Chicago Blackhawks", opponent: "Ottawa Senators", gameId: "1",
      gameStartTime: new Date("2026-12-22T00:00:00Z"), propType: "Shots on Goal", line: 2.5, direction: "OVER", source: "test", ...over,
    },
  });
const read = async (id: string) => {
  const p = await prisma.playerProp.findUniqueOrThrow({ where: { id } });
  return [p.status, p.actualResult];
};

describe("gradeSportProps", () => {
  afterEach(async () => {
    vi.unstubAllGlobals();
    await prisma.pick.deleteMany();
    await prisma.playerProp.deleteMany();
    await prisma.providerCache.deleteMany();
  });
  afterAll(async () => prisma.$disconnect());

  it("grades every prop of a final game from one request, by its own line and side", async () => {
    const hit = await prop("Drake Batherson");
    const miss = await prop("Tim Stutzle");
    const push = await prop("Tim Stutzle", { line: 2 });
    const dnp = await prop("Nick Cousins", { direction: "UNDER" });
    const scratched = await prop("Nobody Here");
    serve({ 1: nhlGame() });
    const s = await gradeSportProps({ now: NOW });
    expect(s).toMatchObject({ games: 1, hit: 1, miss: 1, push: 1, void: 1, ungraded: { absent: 1 } });
    expect(requests).toHaveLength(1);
    expect(await read(hit.id)).toEqual(["hit", 4]);
    expect(await read(miss.id)).toEqual(["miss", 2]);
    expect(await read(push.id)).toEqual(["push", 2]);
    expect(await read(dnp.id)).toEqual(["void", null]);
    expect(await read(scratched.id)).toEqual(["pending", null]);
    expect(gradeLine(s)).toBe("graded 4 prop(s) in 1 game(s): 1 hit, 1 miss, 1 push, 1 void; left ungraded: 1 absent");
  });

  it("writes nothing for a game that isn't final, isn't this game, or can't be fetched", async () => {
    const live = await prop("Drake Batherson");
    const wrong = await prop("Drake Batherson", { gameId: "2" });
    const down = await prop("Drake Batherson", { gameId: "3" });
    serve({ 1: nhlGame({ completed: false }), 2: nhlGame({ teams: ["Boston Bruins", "Ottawa Senators"] }) });
    const s = await gradeSportProps({ now: NOW });
    expect(s.games).toBe(0);
    expect(s.skippedGames.map((g) => g.split(": ")[1]).sort()).toEqual(["ESPN box score unavailable", "ESPN event 2 is Boston Bruins / Ottawa Senators", "not final"]);
    for (const p of [live, wrong, down]) expect(await read(p.id)).toEqual(["pending", null]);
  });

  it("leaves NFL, demo and already-graded props, unfinished games, and props with a pending pick alone", async () => {
    const nfl = await prop("Drake Batherson", { sport: "NFL", league: "NFL" });
    const demo = await prop("Drake Batherson", { isDemo: true });
    const graded = await prop("Drake Batherson", { status: "miss", actualResult: 1 });
    const later = await prop("Drake Batherson", { gameStartTime: new Date("2026-12-22T10:00:00Z") });
    const picked = await prop("Drake Batherson");
    await prisma.pick.create({
      data: { playerPropId: picked.id, date: "2026-12-21", confidenceScore: 55, edgeScore: 0, riskLevel: "Medium", rank: 1, recommendedStake: 3, reasoningSummary: "", deepDiveAnalysis: "" },
    });
    serve({ 1: nhlGame() });
    expect((await gradeSportProps({ now: NOW })).games).toBe(0);
    expect(requests).toHaveLength(0);
    for (const p of [nfl, demo, later, picked]) expect(await read(p.id)).toEqual(["pending", null]);
    expect(await read(graded.id)).toEqual(["miss", 1]);
  });

  it("writes nothing on a dry run", async () => {
    const p = await prop("Drake Batherson");
    serve({ 1: nhlGame() });
    expect((await gradeSportProps({ now: NOW, dryRun: true })).hit).toBe(1);
    expect(await read(p.id)).toEqual(["pending", null]);
  });

  it("on the schedule, looks back a few days and doesn't re-ask about a graded game's absent players", async () => {
    await prop("Nobody Here");
    const old = await prop("Drake Batherson", { gameId: "9", date: "2026-12-10", gameStartTime: new Date("2026-12-11T00:00:00Z") });
    serve({ 1: nhlGame(), 9: nhlGame() });
    expect((await gradeSportProps({ now: NOW, days: 4 })).games).toBe(1);
    expect(await read(old.id)).toEqual(["pending", null]);
    requests = [];
    expect(gradeLine(await gradeSportProps({ now: NOW, days: 4 }))).toMatch(/^skip/);
    expect(requests).toHaveLength(0);
  });
});
