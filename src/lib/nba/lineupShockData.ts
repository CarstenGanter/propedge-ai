import "server-only";
import { prisma } from "@/lib/db/client";
import { fetchLeagueInjuries, type PlayerInjuryEntry } from "@/lib/providers/live/espnInjuries";
import { normalizeTeamName, teamsMatch } from "@/lib/utils/teamName";
import { parseSnapshot } from "@/lib/marketSnapshot";
import { getNbaSlate, type NbaGame } from "./schedule";
import { todayNbaSlate } from "./slate";
import {
  detectNbaLineupShocks,
  type NbaLineupShockAlert,
  type NbaPlayerBaseline,
  type NbaStatusFlip,
} from "./lineupShock";

function medianNum(vals: number[]): number | null {
  if (vals.length === 0) return null;
  const s = [...vals].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 === 1 ? s[mid] : 0.5 * (s[mid - 1] + s[mid]);
}

function normPlayerName(s: string): string {
  return s
    .toLowerCase()
    .replace(/\b(jr|sr|ii|iii|iv|v)\b\.?/g, "")
    .replace(/[^a-z0-9\s]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Load NBA Star-Out Lineup Shock alerts for an Eastern game night using only
 * free ESPN schedules/injuries + local historical NBA prop baselines (0 credits).
 */
export async function getNbaLineupShocks(opts?: {
  date?: string;
  games?: NbaGame[];
  injuries?: PlayerInjuryEntry[];
  now?: Date;
}): Promise<NbaLineupShockAlert[]> {
  const now = opts?.now ?? new Date();
  const date = opts?.date ?? todayNbaSlate(now);

  const [games, injuries] = await Promise.all([
    opts?.games ? Promise.resolve(opts.games) : getNbaSlate(date),
    opts?.injuries
      ? Promise.resolve(opts.injuries)
      : fetchLeagueInjuries("basketball", "nba").catch(() => [] as PlayerInjuryEntry[]),
  ]);

  const upcoming = games.filter((g) => !g.completed && Date.parse(g.tipoffISO) > now.getTime() - 5 * 60_000);
  if (upcoming.length === 0) return [];

  const eventIds = upcoming.map((g) => g.eventId);

  // Build ESPN teamId -> displayName lookup from tonight's slate so resolved playerTeamId maps directly.
  const espnTeamNameById = new Map<string, string>();
  for (const g of games) {
    if (g.home.id) espnTeamNameById.set(g.home.id, g.home.name);
    if (g.away.id) espnTeamNameById.set(g.away.id, g.away.name);
  }

  const [changeRows, recentNbaProps, todayProps, recentQuotes] = await Promise.all([
    prisma.injuryStatusChange.findMany({
      where: { eventId: { in: eventIds } },
      orderBy: { detectedAt: "asc" },
      select: { eventId: true, team: true, playerName: true, fromStatus: true, toStatus: true, detectedAt: true },
    }),
    // Recent NBA props give free historical Points/Rebounds/Assists baselines to identify Stars vs bench players.
    prisma.playerProp.findMany({
      where: {
        isDemo: false,
        sport: "NBA",
        propType: { in: ["Points", "Rebounds", "Assists", "Pts+Reb+Ast"] },
      },
      orderBy: { createdAt: "desc" },
      take: 1500,
      select: {
        date: true,
        gameId: true,
        playerName: true,
        playerTeamId: true,
        team: true,
        opponent: true,
        propType: true,
        line: true,
      },
    }),
    prisma.playerProp.findMany({
      where: {
        isDemo: false,
        sport: "NBA",
        date,
      },
      select: { gameId: true, team: true, opponent: true, marketDataJson: true },
    }),
    prisma.oddsQuote.findMany({
      where: {
        sportKey: "basketball_nba",
        fetchedAt: { gte: new Date(now.getTime() - 24 * 3_600_000) },
      },
      orderBy: { fetchedAt: "desc" },
      take: 500,
      select: { homeTeam: true, awayTeam: true, fetchedAt: true },
    }),
  ]);

  // Build per-player baselines + distinct-game team attribution (never counts multiple
  // prop rows in the same game, which previously caused 1-game away players to tie and
  // get assigned to the home opponent).
  const agg = new Map<
    string,
    {
      playerName: string;
      resolvedTeamId: string | null;
      teamGames: Map<string, Set<string>>;
      canonicalTeamName: Map<string, string>;
      pts: number[];
      reb: number[];
      ast: number[];
      pra: number[];
    }
  >();

  for (const r of recentNbaProps) {
    const key = normPlayerName(r.playerName);
    let entry = agg.get(key);
    if (!entry) {
      entry = {
        playerName: r.playerName,
        resolvedTeamId: null,
        teamGames: new Map(),
        canonicalTeamName: new Map(),
        pts: [],
        reb: [],
        ast: [],
        pra: [],
      };
      agg.set(key, entry);
    }
    if (!entry.resolvedTeamId && r.playerTeamId) entry.resolvedTeamId = r.playerTeamId;

    const pair = [normalizeTeamName(r.team), normalizeTeamName(r.opponent)].sort().join("~");
    const gKey = `${r.date}|${r.gameId ?? pair}`;
    for (const rawTeam of [r.team, r.opponent]) {
      const nt = normalizeTeamName(rawTeam);
      if (!nt) continue;
      if (!entry.canonicalTeamName.has(nt)) entry.canonicalTeamName.set(nt, rawTeam);
      let gSet = entry.teamGames.get(nt);
      if (!gSet) {
        gSet = new Set();
        entry.teamGames.set(nt, gSet);
      }
      gSet.add(gKey);
    }

    if (r.propType === "Points") entry.pts.push(r.line);
    else if (r.propType === "Rebounds") entry.reb.push(r.line);
    else if (r.propType === "Assists") entry.ast.push(r.line);
    else if (r.propType === "Pts+Reb+Ast") entry.pra.push(r.line);
  }

  // Normalized ESPN injury-feed player -> team lookup
  const injTeamByPlayer = new Map<string, string>();
  for (const i of injuries) {
    const k = normPlayerName(i.playerName);
    if (k && i.teamName) injTeamByPlayer.set(k, i.teamName);
  }

  const baselines: NbaPlayerBaseline[] = [];
  for (const [key, entry] of agg.entries()) {
    const ptsLine = medianNum(entry.pts);
    const rebLine = medianNum(entry.reb);
    const astLine = medianNum(entry.ast);
    const directPra = medianNum(entry.pra);
    const summedPra =
      ptsLine != null && (rebLine != null || astLine != null)
        ? ptsLine + (rebLine ?? 0) + (astLine ?? 0)
        : null;
    const praLine = directPra ?? summedPra;

    // 1) ESPN injury feed team (authoritative), 2) ESPN playerTeamId from scoring,
    // 3) strictly unique leader across >=2 distinct games (never breaks 1-game ties toward home team).
    let teamName: string | null =
      injTeamByPlayer.get(key) ??
      (entry.resolvedTeamId ? espnTeamNameById.get(entry.resolvedTeamId) ?? null : null);

    if (!teamName) {
      const counts = [...entry.teamGames.entries()]
        .map(([nt, set]) => ({ nt, n: set.size }))
        .sort((a, b) => b.n - a.n);
      if (counts.length > 0 && counts[0].n >= 2 && counts[0].n > (counts[1]?.n ?? 0)) {
        teamName = entry.canonicalTeamName.get(counts[0].nt) ?? null;
      }
    }

    baselines.push({
      playerName: entry.playerName,
      teamName,
      ptsLine,
      rebLine,
      astLine,
      praLine,
    });
  }

  const flips: NbaStatusFlip[] = changeRows.map((c) => ({
    eventId: c.eventId,
    team: c.team,
    playerName: c.playerName,
    fromStatus: c.fromStatus,
    toStatus: c.toStatus,
    detectedAtISO: c.detectedAt.toISOString(),
  }));

  // Derive true last-odds-fetch time per event from OddsQuote.fetchedAt and snapshot.fetchedAt
  // (never PlayerProp.updatedAt, which changes on addPropToBoard / scoring without a fresh odds fetch).
  const lastFetchedByEvent = new Map<string, string>();
  const recordFetch = (eventId: string, iso: string) => {
    const prev = lastFetchedByEvent.get(eventId);
    if (!prev || iso > prev) lastFetchedByEvent.set(eventId, iso);
  };
  for (const q of recentQuotes) {
    const match = upcoming.find(
      (g) =>
        (teamsMatch(g.home.name, q.homeTeam) && teamsMatch(g.away.name, q.awayTeam)) ||
        (teamsMatch(g.home.name, q.awayTeam) && teamsMatch(g.away.name, q.homeTeam)),
    );
    if (match) recordFetch(match.eventId, q.fetchedAt.toISOString());
  }
  for (const p of todayProps) {
    const fetchedAt = parseSnapshot(p.marketDataJson)?.fetchedAt;
    if (!fetchedAt) continue;
    const match =
      (p.gameId ? upcoming.find((g) => g.eventId === p.gameId) : undefined) ??
      upcoming.find(
        (g) =>
          (teamsMatch(g.home.name, p.team) && teamsMatch(g.away.name, p.opponent)) ||
          (teamsMatch(g.home.name, p.opponent) && teamsMatch(g.away.name, p.team)),
      );
    if (match) recordFetch(match.eventId, fetchedAt);
  }

  return detectNbaLineupShocks({
    date,
    games: upcoming,
    injuries,
    flips,
    baselines,
    lastFetchedByEvent,
    now,
  });
}
