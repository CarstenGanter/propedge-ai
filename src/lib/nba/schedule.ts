import "server-only";
import { cacheGet, cacheSet } from "@/lib/providerCache";
import { teamsMatch } from "@/lib/utils/teamName";
import { addDaysToSlate } from "@/lib/utils/dates";

/**
 * NBA schedule from ESPN's public scoreboard (free, no key). `?dates=YYYYMMDD`
 * returns that Eastern-time game night's slate. Cached in ProviderCache.
 */

const SCOREBOARD = "https://site.api.espn.com/apis/site/v2/sports/basketball/nba/scoreboard";

export interface NbaTeamRef {
  id: string;
  name: string;
  abbr: string;
  score: number | null;
}

export interface NbaGame {
  eventId: string;
  tipoffISO: string;
  home: NbaTeamRef;
  away: NbaTeamRef;
  venue: string | null;
  spreadText: string | null;
  overUnder: number | null;
  completed: boolean;
  statusText: string | null;
}

interface EspnScoreboard {
  events?: {
    id: string;
    date?: string;
    status?: { type?: { completed?: boolean; shortDetail?: string } };
    competitions?: {
      venue?: { fullName?: string };
      odds?: { details?: string; overUnder?: number }[];
      competitors?: {
        homeAway?: string;
        score?: string;
        team?: { id?: string; displayName?: string; abbreviation?: string };
      }[];
      status?: { type?: { completed?: boolean; shortDetail?: string } };
    }[];
  }[];
}

async function fetchJson<T>(url: string, timeoutMs = 8000): Promise<T | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      signal: controller.signal,
      cache: "no-store",
      headers: { accept: "application/json" },
    });
    if (!res.ok) return null;
    return (await res.json()) as T;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

function parseGames(data: EspnScoreboard | null): NbaGame[] {
  const out: NbaGame[] = [];
  for (const ev of data?.events ?? []) {
    const comp = ev.competitions?.[0];
    const home = comp?.competitors?.find((c) => c.homeAway === "home");
    const away = comp?.competitors?.find((c) => c.homeAway === "away");
    if (!ev.date || !home?.team?.displayName || !away?.team?.displayName) continue;
    const toRef = (c: NonNullable<typeof home>): NbaTeamRef => ({
      id: String(c.team?.id ?? ""),
      name: c.team?.displayName ?? "",
      abbr: c.team?.abbreviation ?? "",
      score: c.score != null && c.score !== "" && Number.isFinite(Number(c.score)) ? Number(c.score) : null,
    });
    const status = comp?.status?.type ?? ev.status?.type;
    out.push({
      eventId: ev.id,
      tipoffISO: ev.date,
      home: toRef(home),
      away: toRef(away),
      venue: comp?.venue?.fullName ?? null,
      spreadText: comp?.odds?.[0]?.details ?? null,
      overUnder: comp?.odds?.[0]?.overUnder ?? null,
      completed: Boolean(status?.completed),
      statusText: status?.shortDetail ?? null,
    });
  }
  out.sort((a, b) => a.tipoffISO.localeCompare(b.tipoffISO));
  return out;
}

const SLATE_TTL = 10 * 60 * 1000;

/** NBA games on an Eastern-time slate date ("YYYY-MM-DD"). */
export async function getNbaSlate(date: string, opts?: { maxAgeMs?: number }): Promise<NbaGame[]> {
  const key = `nba:slate:${date}`;
  const cached = await cacheGet<NbaGame[]>(key, opts?.maxAgeMs ?? SLATE_TTL);
  if (cached) return cached.value;
  const data = await fetchJson<EspnScoreboard>(`${SCOREBOARD}?dates=${date.replace(/-/g, "")}`);
  if (!data) {
    const stale = await cacheGet<NbaGame[]>(key);
    return stale?.value ?? [];
  }
  const games = parseGames(data);
  await cacheSet(key, games);
  return games;
}

/** Match a prop's home/away teams against a slate's games. */
export function findNbaGame(games: NbaGame[], teamA: string, teamB: string): NbaGame | null {
  return (
    games.find(
      (g) =>
        (teamsMatch(g.home.name, teamA) && teamsMatch(g.away.name, teamB)) ||
        (teamsMatch(g.home.name, teamB) && teamsMatch(g.away.name, teamA)),
    ) ?? null
  );
}

/** First date from `startDate` onward (up to `lookaheadDays`) that has NBA games. */
export async function resolveNbaSlateDate(
  startDate: string,
  lookaheadDays = 5,
): Promise<{ date: string; games: NbaGame[] } | null> {
  for (let i = 0; i <= lookaheadDays; i++) {
    const date = addDaysToSlate(startDate, i);
    const games = await getNbaSlate(date);
    if (games.length > 0) return { date, games };
  }
  return null;
}

/** Most recent date before `beforeDate` (up to `lookbackDays`) that had NBA games. */
export async function previousNbaSlateDate(beforeDate: string, lookbackDays = 5): Promise<string | null> {
  for (let i = 1; i <= lookbackDays; i++) {
    const date = addDaysToSlate(beforeDate, -i);
    const games = await getNbaSlate(date);
    if (games.length > 0) return date;
  }
  return null;
}
