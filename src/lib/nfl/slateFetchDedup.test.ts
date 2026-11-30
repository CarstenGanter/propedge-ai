import { afterAll, describe, expect, it, vi } from "vitest";
import { createIsolatedDb } from "@/test/isolatedDb";

// Offline: every paid or networked module is replaced; the database is a fresh
// migrated SQLite file, never prisma/dev.db.
const paidFetches: string[] = [];
vi.mock("server-only", () => ({}));
vi.mock("@/lib/settings", () => ({ getSettings: async () => ({ nflMarkets: ["Receptions"], oddsCreditFloor: 25, nflMaxGames: 16 }) }));
vi.mock("@/lib/providers/config", () => ({ hasKey: () => true }));
vi.mock("@/lib/providers/live/theOddsApi", () => ({
  listEvents: async () => ({ events: [{ id: "ev1", commenceTime: "2026-12-01T01:15:00Z", homeTeam: "Tampa Bay Buccaneers", awayTeam: "Carolina Panthers" }], status: { ok: true, remaining: 300, used: 200 } }),
  filterEventsForSlate: (events: unknown[]) => events,
  notStartedYet: (events: unknown[]) => events,
  estimateCredits: (games: number, markets: number) => games * markets,
  fetchPlayerProps: async () => ({ quotes: [], status: { remaining: 296, used: 204 } }),
}));
vi.mock("@/lib/oddsIngest", () => ({
  ingestOddsPropsForSport: async (_sport: string, o: { slateDate: string }) => {
    paidFetches.push(o.slateDate);
    await new Promise((r) => setTimeout(r, 150)); // a fetch in flight
    return { imported: 10, creditsRemaining: 296, ok: true };
  },
}));
vi.mock("./schedule", () => ({ getNflSlate: async () => [{ eventId: "espn1" }], findNflGame: () => null }));
vi.mock("./gameContext", () => ({ warmNflGameContexts: async () => 0 }));
vi.mock("./defenseCache", () => ({ refreshNflDefense: async () => null, getDefenseAgg: async () => ({}) }));
vi.mock("@/lib/providers/live/nflverse", () => ({ refreshNflverse: async () => null }));
vi.mock("@/lib/generate", () => ({ generatePicksForDate: async () => null }));
vi.mock("@/lib/generateTeams", () => ({ generateTeamPicksForDate: async () => null }));

createIsolatedDb();
const { prisma } = await import("@/lib/db/client");
const { ingestNflSlate, estimateNflFetch } = await import("./ingest");

describe("paid slate fetches are never doubled", () => {
  afterAll(async () => prisma.$disconnect());

  it("two fetches started together buy once: the second is refused while the first holds the lock", async () => {
    const [a, b] = await Promise.all([ingestNflSlate("2026-11-30"), ingestNflSlate("2026-11-30")]);
    expect(paidFetches).toHaveLength(1);
    const refused = [a, b].find((s) => s.reason?.includes("Another props fetch is running"));
    expect(refused).toBeDefined();
    // The lock is released afterwards.
    expect(await prisma.providerCache.findUnique({ where: { key: "lock:nfl:slate-fetch" } })).toBeNull();
  });

  it("a game the ledger shows was paid for blocks a repeat, even with no quotes stored (a crash mid-fetch)", async () => {
    await prisma.creditSpend.create({
      data: { at: new Date("2026-11-30T21:00:00Z"), kind: "slate", credits: 4, remaining: 296, endpoint: "/sports/americanfootball_nfl/events/ev1/odds/?markets=player_receptions", status: 200 },
    });
    const est = await estimateNflFetch("2026-11-30");
    expect(est.refetchBlocked).toBe(true);
    expect(est.allowed).toBe(false);
    expect((await estimateNflFetch("2026-11-30", { allowRefetch: true })).allowed).toBe(true);
  });
});
