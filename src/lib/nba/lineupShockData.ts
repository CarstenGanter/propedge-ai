import "server-only";
import { prisma } from "@/lib/db/client";
import { fetchLeagueInjuries, type PlayerInjuryEntry } from "@/lib/providers/live/espnInjuries";
import { todaySlate } from "@/lib/utils/dates";
import { teamsMatch } from "@/lib/utils/teamName";
import { getNbaSlate, type NbaGame } from "./schedule";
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

/**
 * Load NBA Star-Out Lineup Shock alerts for a game night using only free ESPN
 * schedules/injuries + local historical NBA prop baselines (0 Odds API credits).
 */
export async function getNbaLineupShocks(opts?: {
  date?: string;
  games?: NbaGame[];
  injuries?: PlayerInjuryEntry[];
  now?: Date;
}): Promise<NbaLineupShockAlert[]> {
  const now = opts?.now ?? new Date();
  const date = opts?.date ?? todaySlate();

  const [games, injuries] = await Promise.all([
    opts?.games ? Promise.resolve(opts.games) : getNbaSlate(date),
    opts?.injuries
      ? Promise.resolve(opts.injuries)
      : fetchLeagueInjuries("basketball", "nba").catch(() => [] as PlayerInjuryEntry[]),
  ]);

  const upcoming = games.filter((g) => !g.completed && Date.parse(g.tipoffISO) > now.getTime() - 5 * 60_000);
  if (upcoming.length === 0) return [];

  const eventIds = upcoming.map((g) => g.eventId);

  const [changeRows, recentNbaProps, todayEventProps] = await Promise.all([
    prisma.injuryStatusChange.findMany({
      where: { eventId: { in: eventIds } },
      orderBy: { detectedAt: "asc" },
      select: { eventId: true, team: true, playerName: true, fromStatus: true, toStatus: true, detectedAt: true },
    }),
    // Recent NBA props give us free historical Points/Rebounds/Assists baselines to identify Stars vs bench players.
    prisma.playerProp.findMany({
      where: {
        isDemo: false,
        sport: "NBA",
        propType: { in: ["Points", "Rebounds", "Assists", "Pts+Reb+Ast"] },
      },
      orderBy: { createdAt: "desc" },
      take: 1500,
      select: {
        playerName: true,
        team: true,
        opponent: true,
        propType: true,
        line: true,
        createdAt: true,
      },
    }),
    prisma.playerProp.findMany({
      where: {
        isDemo: false,
        sport: "NBA",
        date,
        gameId: { in: eventIds },
      },
      select: { gameId: true, updatedAt: true },
    }),
  ]);

  // Build per-player Points/Rebounds/Assists baselines + best-guess team from recent NBA props.
  const agg = new Map<
    string,
    { playerName: string; teams: Map<string, number>; pts: number[]; reb: number[]; ast: number[]; pra: number[] }
  >();
  for (const r of recentNbaProps) {
    const key = r.playerName.trim().toLowerCase();
    let entry = agg.get(key);
    if (!entry) {
      entry = { playerName: r.playerName, teams: new Map(), pts: [], reb: [], ast: [], pra: [] };
      agg.set(key, entry);
    }
    // Count how often each side appears; a player's true team appears across multiple games against different opponents.
    entry.teams.set(r.team, (entry.teams.get(r.team) ?? 0) + 1);
    entry.teams.set(r.opponent, (entry.teams.get(r.opponent) ?? 0) + 1);
    if (r.propType === "Points") entry.pts.push(r.line);
    else if (r.propType === "Rebounds") entry.reb.push(r.line);
    else if (r.propType === "Assists") entry.ast.push(r.line);
    else if (r.propType === "Pts+Reb+Ast") entry.pra.push(r.line);
  }

  // Also cross-check against ESPN's injury feed team names when present.
  const injTeamByPlayer = new Map<string, string>();
  for (const i of injuries) injTeamByPlayer.set(i.playerName.trim().toLowerCase(), i.teamName);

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

    // Infer the player's actual team: prefer ESPN injury team if listed, else the team appearing in the most games.
    let teamName: string | null = injTeamByPlayer.get(key) ?? null;
    if (!teamName) {
      const sortedTeams = [...entry.teams.entries()].sort((a, b) => b[1] - a[1]);
      if (sortedTeams.length > 0) {
        // Only lock in a team if they played for it across at least 2 distinct appearances (or it's on tonight's slate).
        const tonightMatch = sortedTeams.find(([t]) =>
          upcoming.some((g) => teamsMatch(t, g.home.name) || teamsMatch(t, g.away.name)),
        );
        teamName = (sortedTeams[0][1] >= 2 ? sortedTeams[0][0] : tonightMatch?.[0]) ?? null;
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

  const lastFetchedByEvent = new Map<string, string>();
  for (const p of todayEventProps) {
    if (!p.gameId) continue;
    const iso = p.updatedAt.toISOString();
    const prev = lastFetchedByEvent.get(p.gameId);
    if (!prev || iso > prev) lastFetchedByEvent.set(p.gameId, iso);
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
