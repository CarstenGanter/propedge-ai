import "server-only";
import { cacheGet, cacheSet } from "@/lib/providerCache";
import { teamsMatch } from "@/lib/utils/teamName";

/**
 * NHL schedule from ESPN's public scoreboard (free, no key).
 * `?dates=YYYYMMDD` returns that Eastern-time game night's slate.
 */

const SCOREBOARD = "https://site.api.espn.com/apis/site/v2/sports/hockey/nhl/scoreboard";

export interface NhlTeamRef {
  id: string;
  name: string;
  abbr: string;
  score: number | null;
}

export interface NhlGame {
  eventId: string;
  puckDropISO: string;
  home: NhlTeamRef;
  away: NhlTeamRef;
  venue: string | null;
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

function parseGames(data: EspnScoreboard | null): NhlGame[] {
  const out: NhlGame[] = [];
  for (const ev of data?.events ?? []) {
    const comp = ev.competitions?.[0];
    const home = comp?.competitors?.find((c) => c.homeAway === "home");
    const away = comp?.competitors?.find((c) => c.homeAway === "away");
    if (!ev.date || !home?.team?.displayName || !away?.team?.displayName) continue;
    const toRef = (c: NonNullable<typeof home>): NhlTeamRef => ({
      id: String(c.team?.id ?? ""),
      name: c.team?.displayName ?? "",
      abbr: c.team?.abbreviation ?? "",
      score: c.score != null && c.score !== "" && Number.isFinite(Number(c.score)) ? Number(c.score) : null,
    });
    const status = comp?.status?.type ?? ev.status?.type;
    out.push({
      eventId: ev.id,
      puckDropISO: ev.date,
      home: toRef(home),
      away: toRef(away),
      venue: comp?.venue?.fullName ?? null,
      completed: Boolean(status?.completed),
      statusText: status?.shortDetail ?? null,
    });
  }
  out.sort((a, b) => a.puckDropISO.localeCompare(b.puckDropISO));
  return out;
}

const SLATE_TTL = 10 * 60 * 1000;

/** NHL games on an Eastern-time slate date ("YYYY-MM-DD"). */
export async function getNhlSlate(date: string, opts?: { maxAgeMs?: number }): Promise<NhlGame[]> {
  const key = `nhl:slate:${date}`;
  const cached = await cacheGet<NhlGame[]>(key, opts?.maxAgeMs ?? SLATE_TTL);
  if (cached) return cached.value;
  const data = await fetchJson<EspnScoreboard>(`${SCOREBOARD}?dates=${date.replace(/-/g, "")}`);
  if (!data) {
    const stale = await cacheGet<NhlGame[]>(key);
    return stale?.value ?? [];
  }
  const games = parseGames(data);
  await cacheSet(key, games);
  return games;
}

/** Match a prop's home/away teams against an NHL slate's games. */
export function findNhlGame(games: NhlGame[], teamA: string, teamB: string): NhlGame | null {
  return (
    games.find(
      (g) =>
        (teamsMatch(g.home.name, teamA) && teamsMatch(g.away.name, teamB)) ||
        (teamsMatch(g.home.name, teamB) && teamsMatch(g.away.name, teamA)),
    ) ?? null
  );
}
