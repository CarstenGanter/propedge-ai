import type { Sport } from "@/types";

/**
 * Best-effort integration with ESPN's public (no-key) site API. Everything here
 * is defensive: any network/parse failure returns null so the app falls back to
 * manual/demo data. These endpoints are undocumented and may change.
 */

const SPORT_PATH: Partial<Record<Sport, { sport: string; league: string }>> = {
  NFL: { sport: "football", league: "nfl" },
  NBA: { sport: "basketball", league: "nba" },
  NCAAB: { sport: "basketball", league: "mens-college-basketball" },
  MLB: { sport: "baseball", league: "mlb" },
  WNBA: { sport: "basketball", league: "wnba" },
  NHL: { sport: "hockey", league: "nhl" },
  Soccer: { sport: "soccer", league: "usa.1" },
};

/** Soccer spans competitions; map a prop's competition label to its ESPN path. */
const SOCCER_LEAGUE_PATH: Record<string, string> = {
  "World Cup": "fifa.world",
  MLS: "usa.1",
};

/** Resolve the ESPN {sport,league} path, routing soccer by its competition label. */
function pathFor(sport: string, league?: string): { sport: string; league: string } | null {
  const base = SPORT_PATH[sport as Sport];
  if (!base) return null;
  if (sport === "Soccer" && league && SOCCER_LEAGUE_PATH[league]) {
    return { sport: "soccer", league: SOCCER_LEAGUE_PATH[league] };
  }
  return base;
}

export function espnSupportsSport(sport: string): boolean {
  return sport in SPORT_PATH;
}

/** Exported path resolver so other live modules share one sport→{sport,league} map. */
export function espnPathForSport(
  sport: string,
  league?: string,
): { sport: string; league: string } | null {
  return pathFor(sport, league);
}

async function fetchJson<T = unknown>(
  url: string,
  timeoutMs = 6000,
): Promise<T | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      signal: controller.signal,
      headers: { accept: "application/json" },
      // Live sports data changes constantly; never serve stale.
      cache: "no-store",
    });
    if (!res.ok) return null;
    return (await res.json()) as T;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

const COMBINING_MARKS = new RegExp("[\\u0300-\\u036f]", "g");

export function normalizeName(name: string): string {
  return name
    .toLowerCase()
    .normalize("NFD")
    .replace(COMBINING_MARKS, "")
    .replace(/[^a-z\s]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Generational suffixes, which the NFL is full of. ESPN writes "Deebo Samuel
 * Sr." where the sportsbooks write "Deebo Samuel"; without stripping these the
 * suffix becomes the surname and every such player fails to match.
 */
const NAME_SUFFIXES = new Set(["jr", "sr", "ii", "iii", "iv", "v"]);

/** Name words with any generational suffix removed (exported for tests). */
export function nameParts(name: string): string[] {
  const parts = normalizeName(name).split(" ").filter(Boolean);
  while (parts.length > 1 && NAME_SUFFIXES.has(parts[parts.length - 1])) parts.pop();
  return parts;
}

export function nameMatches(a: string, b: string): boolean {
  const pa = nameParts(a);
  const pb = nameParts(b);
  if (pa.length === 0 || pb.length === 0) return false;
  if (pa.join(" ") === pb.join(" ")) return true;
  // last name + first initial match
  const aLast = pa[pa.length - 1];
  const bLast = pb[pb.length - 1];
  return aLast === bLast && pa[0][0] === pb[0][0];
}

interface EspnEvent {
  id: string;
  competitions?: {
    competitors?: { team?: { displayName?: string; abbreviation?: string; name?: string } }[];
    status?: { type?: { completed?: boolean } };
  }[];
  status?: { type?: { completed?: boolean } };
}

/** Find a completed (or any) event on a date that involves both teams. */
export async function findEvent(
  sport: string,
  dateYYYYMMDD: string,
  team: string,
  opponent: string,
  league?: string,
): Promise<{ eventId: string; completed: boolean } | null> {
  const path = pathFor(sport, league);
  if (!path) return null;
  const url = `https://site.api.espn.com/apis/site/v2/sports/${path.sport}/${path.league}/scoreboard?dates=${dateYYYYMMDD}`;
  const data = await fetchJson<{ events?: EspnEvent[] }>(url);
  if (!data?.events) return null;

  const teamMatches = (name: string | undefined, target: string) => {
    if (!name) return false;
    const n = normalizeName(name);
    const t = normalizeName(target);
    return n.includes(t) || t.includes(n) || n.split(/\s+/).some((w) => t.includes(w) && w.length > 3);
  };

  for (const ev of data.events) {
    const comp = ev.competitions?.[0];
    const names = comp?.competitors?.map((c) => c.team?.displayName ?? c.team?.name ?? "") ?? [];
    const hasTeam = names.some((n) => teamMatches(n, team));
    const hasOpp = names.some((n) => teamMatches(n, opponent));
    if (hasTeam && hasOpp) {
      const completed =
        comp?.status?.type?.completed ?? ev.status?.type?.completed ?? false;
      return { eventId: ev.id, completed };
    }
  }
  return null;
}

export interface EspnEventMeta {
  eventId: string;
  dateISO: string | null;
  homeTeamName: string | null;
  awayTeamName: string | null;
  homeTeamId: string | null;
  awayTeamId: string | null;
}

interface EspnScoreboardEvent {
  id: string;
  date?: string;
  competitions?: {
    competitors?: {
      homeAway?: string;
      team?: { id?: string; displayName?: string; name?: string };
    }[];
  }[];
}

/**
 * Full event metadata (home/away team names + ids + start time) for a game on a
 * date involving both teams. Used to derive home/away splits & rest days.
 */
export async function findEventMeta(
  sport: string,
  dateYYYYMMDD: string,
  team: string,
  opponent: string,
  league?: string,
): Promise<EspnEventMeta | null> {
  const path = pathFor(sport, league);
  if (!path) return null;
  const url = `https://site.api.espn.com/apis/site/v2/sports/${path.sport}/${path.league}/scoreboard?dates=${dateYYYYMMDD}`;
  const data = await fetchJson<{ events?: EspnScoreboardEvent[] }>(url);
  if (!data?.events) return null;

  const teamMatches = (name: string | undefined, target: string) => {
    if (!name) return false;
    const n = normalizeName(name);
    const t = normalizeName(target);
    return n.includes(t) || t.includes(n) || n.split(/\s+/).some((w) => t.includes(w) && w.length > 3);
  };

  for (const ev of data.events) {
    const comp = ev.competitions?.[0];
    const competitors = comp?.competitors ?? [];
    const home = competitors.find((c) => c.homeAway === "home");
    const away = competitors.find((c) => c.homeAway === "away");
    const names = competitors.map((c) => c.team?.displayName ?? c.team?.name ?? "");
    if (names.some((n) => teamMatches(n, team)) && names.some((n) => teamMatches(n, opponent))) {
      return {
        eventId: ev.id,
        dateISO: ev.date ?? null,
        homeTeamName: home?.team?.displayName ?? home?.team?.name ?? null,
        awayTeamName: away?.team?.displayName ?? away?.team?.name ?? null,
        homeTeamId: home?.team?.id ?? null,
        awayTeamId: away?.team?.id ?? null,
      };
    }
  }
  return null;
}

// Candidate ESPN stat labels/abbreviations per prop type (lowercased contains-match).
const STAT_MATCHERS: Record<string, string[]> = {
  points: ["pts", "points"],
  rebounds: ["reb", "rebounds"],
  assists: ["ast", "assists"],
  "3-pointers made": ["3pt", "3pm", "three point"],
  "passing yards": ["passing yards", "yds"],
  "rushing yards": ["rushing yards", "rush yds"],
  "receiving yards": ["receiving yards", "rec yds"],
  receptions: ["receptions", "rec"],
  "shots on goal": ["sog", "shots"],
  goals: ["g", "goals"],
  saves: ["saves", "sv"],
  hits: ["h", "hits"],
  "total bases": ["tb", "total bases"],
  strikeouts: ["k", "so", "strikeouts"],
  rbis: ["rbi", "rbis"],
};

export interface EspnBoxAthlete {
  athlete?: { displayName?: string };
  stats?: string[];
  didNotPlay?: boolean;
}
export interface EspnStatGroup {
  name?: string;
  labels?: string[];
  names?: string[];
  keys?: string[];
  athletes?: EspnBoxAthlete[];
}
interface EspnTeamPlayers {
  statistics?: EspnStatGroup[];
}
interface EspnSummary {
  header?: {
    competitions?: {
      status?: { type?: { completed?: boolean } };
      competitors?: { team?: { displayName?: string } }[];
    }[];
  };
  boxscore?: { players?: EspnTeamPlayers[] };
}

/**
 * NFL box scores: labels are generic ("YDS", "REC", "TD") and repeat across the
 * passing/rushing/receiving groups, so football settlement matches on the
 * group's `name` and its machine `keys` instead. A compound key like
 * "completions/passingAttempts" is split with `part`.
 */
interface FootballBoxKey {
  group: string;
  key: string;
  part?: "first" | "second";
}
const FOOTBALL_BOX_KEYS: Record<string, FootballBoxKey[]> = {
  "passing yards": [{ group: "passing", key: "passingYards" }],
  "rushing yards": [{ group: "rushing", key: "rushingYards" }],
  "receiving yards": [{ group: "receiving", key: "receivingYards" }],
  receptions: [{ group: "receiving", key: "receptions" }],
  "pass tds": [{ group: "passing", key: "passingTouchdowns" }],
  completions: [{ group: "passing", key: "completions/passingAttempts", part: "first" }],
  "pass attempts": [{ group: "passing", key: "completions/passingAttempts", part: "second" }],
  "rush attempts": [{ group: "rushing", key: "rushingAttempts" }],
  "rush+rec yards": [
    { group: "rushing", key: "rushingYards" },
    { group: "receiving", key: "receivingYards" },
  ],
};

/**
 * One box-score cell as a number, or null when it isn't one (exported for
 * tests). Cells are a plain number, possibly negative ("-3" rushing yards), or
 * made-attempted ("6-13", the first number counts); "a/b" pairs pick a side
 * with `part`. A placeholder ("--", "") is unknown, never 0 — splitting "-3"
 * on "-" used to read negative yards as 0.
 */
export function parseBoxNumber(raw: string | null | undefined, part?: "first" | "second"): number | null {
  if (raw == null) return null;
  const pieces = String(raw).split("/");
  const piece = (part === "second" ? pieces[1] : pieces[0])?.trim();
  if (!piece) return null;
  const m = /^(-?\d+(?:\.\d+)?)(?:-\d+(?:\.\d+)?)?$/.exec(piece);
  return m ? Number(m[1]) : null;
}

/**
 * Which box-score name is this player, decided once across the whole box score
 * (exported for tests). Each team has its own stat groups, so matching group
 * by group let a namesake on the other sideline count: on 2026-11-15 Trevor
 * Etienne (CAR) matched exactly in Carolina's rushing group (1 yard) and, by
 * surname and initial, Travis Etienne Jr. in New Orleans' (14) — settled as
 * 15 and a false hit. An exact full-name match anywhere wins; a fuzzy match is
 * taken only when it is the only one. Null when nobody matches.
 */
export function resolveBoxPlayer(groups: EspnStatGroup[], playerName: string): { name: string } | "ambiguous" | null {
  const names = [...new Set(groups.flatMap((g) => (g.athletes ?? []).map((a) => a.athlete?.displayName).filter((n): n is string => !!n)))];
  const wanted = nameParts(playerName).join(" ");
  const exact = names.filter((n) => nameParts(n).join(" ") === wanted);
  if (exact.length === 1) return { name: exact[0] };
  if (exact.length > 1) return "ambiguous";
  const fuzzy = names.filter((n) => nameMatches(n, playerName));
  if (fuzzy.length > 1) return "ambiguous";
  return fuzzy.length === 1 ? { name: fuzzy[0] } : null;
}

/** The resolved player's rows in these groups; more than one means two players share the name. */
function rowsOf(groups: EspnStatGroup[], name: string): EspnBoxAthlete[] {
  return groups.flatMap((g) => (g.athletes ?? []).filter((a) => a.athlete?.displayName === name));
}

/**
 * What a box score says about one player's stat. Each case is kept apart: a
 * single null used to mean all of them, and every one was reported as "player
 * absent", sending a fetch failure or a name collision to the nflverse
 * fallback (and once, every combo prop to manual).
 */
export type BoxStat =
  | { kind: "stat"; value: number }
  /** Listed in the final box score as DNP (didNotPlay flag or 0 minutes played): void/push. */
  | { kind: "dnp" }
  /** The final box score lists the player nowhere: likely inactive or never on the field. */
  | { kind: "absent" }
  /** The player is there but the stat can't be read (key renamed, placeholder cell). */
  | { kind: "unreadable"; reason: string }
  /** More than one player in the box score matches the name. */
  | { kind: "ambiguous" }
  /** The box score couldn't be fetched, or has no player stats yet. */
  | { kind: "unavailable"; reason: string };

const valueOf = (b: BoxStat): number | null => (b.kind === "stat" ? b.value : null);

/** Did this player record a stat in any group of the final box score? */
export function appearsInBoxScore(groups: EspnStatGroup[], playerName: string): boolean {
  const who = resolveBoxPlayer(groups, playerName);
  return who != null && who !== "ambiguous";
}

/**
 * Pure football box-score reader (exported for tests). For summed props, a
 * player present in one group but not the other counts 0 there.
 *
 * ESPN lists a player in a group only when they recorded something in it, so a
 * receiver with no catches is simply absent. That is a genuine zero, not missing
 * data — provided the player shows up elsewhere in the box score, which proves
 * they played. If they appear nowhere, they're "absent" (maybe inactive): the
 * caller decides what that means.
 */
export function footballBoxStat(groups: EspnStatGroup[], playerName: string, propType: string): BoxStat {
  const spec = FOOTBALL_BOX_KEYS[propType.toLowerCase()];
  if (!spec) return { kind: "unreadable", reason: `no box-score key for ${propType}` };
  const who = resolveBoxPlayer(groups, playerName);
  if (who === "ambiguous") return { kind: "ambiguous" };
  if (!who) return { kind: "absent" };
  let total = 0;
  for (const { group, key, part } of spec) {
    const named = groups.filter((g) => (g.name ?? "").toLowerCase() === group);
    const hits = named.flatMap((g) => rowsOf([g], who.name).map((row) => ({ g, row })));
    if (hits.length > 1) return { kind: "ambiguous" };
    if (hits.length === 0) continue; // played (listed elsewhere) but nothing in this group: 0
    const { g, row } = hits[0];
    // The player is in this group but the stat can't be read (ESPN renamed
    // the key, or the cell is a placeholder): unknown, not a confident 0.
    const idx = (g.keys ?? []).indexOf(key);
    if (idx < 0) return { kind: "unreadable", reason: `ESPN's ${group} stats no longer list "${key}"` };
    const raw = row.stats?.[idx];
    const n = parseBoxNumber(raw, part);
    if (n == null) return { kind: "unreadable", reason: `${group} "${key}" reads "${raw ?? ""}"` };
    total += n;
  }
  return { kind: "stat", value: total };
}

/** footballBoxStat as a number, null for anything but a stat. */
export function extractFootballBoxStat(groups: EspnStatGroup[], playerName: string, propType: string): number | null {
  return valueOf(footballBoxStat(groups, playerName, propType));
}

/**
 * Basketball box scores (NBA, WNBA, NCAAB) by machine key, like football. Two
 * reasons not to use the display labels: a combo prop (Pts+Reb+Ast) sums
 * several columns, which a label lookup can't, and a substring match on "REB"
 * also hits "OREB". On 2026-07-28 Napheesa Collier's Pts+Reb+Ast (15/6/3 in a
 * 100-93 Lynx win) was reported "not in the box score" because no combo was
 * recognised.
 */
const BASKETBALL_BOX_KEYS: Record<string, { key: string; part?: "first" }[]> = {
  points: [{ key: "points" }],
  rebounds: [{ key: "rebounds" }],
  assists: [{ key: "assists" }],
  "3-pointers made": [{ key: "threePointFieldGoalsMade-threePointFieldGoalsAttempted", part: "first" }],
  "pts+reb+ast": [{ key: "points" }, { key: "rebounds" }, { key: "assists" }],
  "steals+blocks": [{ key: "steals" }, { key: "blocks" }],
};

/** True when a basketball minutes cell indicates 0 minutes played ("0", "0:00", "0.0", "--", ""). */
function isZeroMinutes(raw: string | undefined): boolean {
  if (raw == null) return false;
  const s = raw.trim();
  if (s === "" || s === "--") return true;
  if (/^0+(?::0+)?$/.test(s)) return true;
  const n = Number(s);
  return Number.isFinite(n) && n === 0;
}

/**
 * Pure basketball box-score reader (exported for tests). A player who dressed
 * and did not play is listed with `didNotPlay: true`, 0 minutes, no stats, or
 * "--" cells — never graded as a real 0 stat line.
 */
export function basketballBoxStat(groups: EspnStatGroup[], playerName: string, propType: string): BoxStat {
  const spec = BASKETBALL_BOX_KEYS[propType.toLowerCase()];
  if (!spec) return { kind: "unreadable", reason: `no box-score key for ${propType}` };
  const who = resolveBoxPlayer(groups, playerName);
  if (who === "ambiguous") return { kind: "ambiguous" };
  if (!who) return { kind: "absent" };
  const hits = groups
    .filter((g) => spec.every(({ key }) => (g.keys ?? []).includes(key)))
    .flatMap((g) => rowsOf([g], who.name).map((row) => ({ g, row })));
  if (hits.length > 1) return { kind: "ambiguous" };
  for (const { g, row } of hits) {
    if (row.didNotPlay === true) return { kind: "dnp" };
    const keys = g.keys ?? [];
    const stats = row.stats ?? [];
    if (stats.length === 0 || stats.every((c) => c.trim() === "--" || c.trim() === "")) return { kind: "absent" };
    const minIdx = keys.indexOf("minutes");
    if (minIdx >= 0 && minIdx < stats.length && isZeroMinutes(stats[minIdx])) return { kind: "dnp" };
    let total = 0;
    for (const { key } of spec) {
      const raw = stats[keys.indexOf(key)];
      const n = parseBoxNumber(raw);
      if (n == null) return { kind: "unreadable", reason: `"${key}" reads "${raw ?? ""}"` };
      total += n;
    }
    return { kind: "stat", value: total };
  }
  return { kind: "absent" };
}

/**
 * Hockey box scores by machine key. Labels are a trap here: "S" (shotsTotal)
 * is shots on goal, while "SOG" (shootoutGoals) is shootout goals — 0 for
 * nearly every skater, so matching the label settled every Shots on Goal Under
 * as a win.
 */
const HOCKEY_BOX_KEYS: Record<string, string[]> = {
  "shots on goal": ["shotsTotal"],
  goals: ["goals"],
  assists: ["assists"],
  points: ["goals", "assists"],
  saves: ["saves"],
};

/**
 * Pure hockey box-score reader (exported for tests). ESPN lists only players
 * who dressed, so a scratch is "absent"; 0:00 on ice is a DNP. Neither is
 * ever graded as a real 0.
 */
export function hockeyBoxStat(groups: EspnStatGroup[], playerName: string, propType: string): BoxStat {
  const spec = HOCKEY_BOX_KEYS[propType.toLowerCase()];
  if (!spec) return { kind: "unreadable", reason: `no box-score key for ${propType}` };
  const who = resolveBoxPlayer(groups, playerName);
  if (who === "ambiguous") return { kind: "ambiguous" };
  if (!who) return { kind: "absent" };
  const hits = groups.flatMap((g) => rowsOf([g], who.name).map((row) => ({ keys: g.keys ?? [], row })));
  if (hits.length > 1) return { kind: "ambiguous" };
  const { keys, row } = hits[0];
  if (row.didNotPlay === true) return { kind: "dnp" };
  const stats = row.stats ?? [];
  const toi = keys.indexOf("timeOnIce");
  if (toi >= 0 && toi < stats.length && isZeroMinutes(stats[toi])) return { kind: "dnp" };
  let total = 0;
  for (const key of spec) {
    const idx = keys.indexOf(key);
    if (idx < 0) return { kind: "unreadable", reason: `ESPN's hockey stats no longer list "${key}" for this player` };
    const n = parseBoxNumber(stats[idx]);
    if (n == null) return { kind: "unreadable", reason: `"${key}" reads "${stats[idx] ?? ""}"` };
    total += n;
  }
  return { kind: "stat", value: total };
}

/** basketballBoxStat as a number, null for anything but a stat. */
export function extractBasketballBoxStat(groups: EspnStatGroup[], playerName: string, propType: string): number | null {
  return valueOf(basketballBoxStat(groups, playerName, propType));
}

/** Whether ESPN settlement can grade this prop type at all — otherwise a null is not "absent". */
export function espnGradesProp(sport: string, propType: string, league?: string): boolean {
  const path = pathFor(sport, league);
  if (!path) return false;
  const t = propType.toLowerCase();
  if (path.sport === "football") return t in FOOTBALL_BOX_KEYS;
  if (path.sport === "basketball") return t in BASKETBALL_BOX_KEYS;
  if (path.sport === "hockey") return t in HOCKEY_BOX_KEYS;
  return t in STAT_MATCHERS;
}

/** One game's whole box score, for grading every prop in it from a single request. */
export interface EventBox {
  completed: boolean;
  teams: string[];
  groups: EspnStatGroup[];
}

export async function fetchEventBox(sport: string, eventId: string, league?: string): Promise<EventBox | null> {
  const path = pathFor(sport, league);
  if (!path) return null;
  const data = await fetchJson<EspnSummary>(`https://site.api.espn.com/apis/site/v2/sports/${path.sport}/${path.league}/summary?event=${eventId}`, 15_000);
  const game = data?.header?.competitions?.[0];
  if (!game) return null;
  return {
    completed: game.status?.type?.completed === true,
    teams: (game.competitors ?? []).map((c) => c.team?.displayName).filter((n): n is string => !!n),
    groups: (data?.boxscore?.players ?? []).flatMap((t) => t.statistics ?? []),
  };
}

/** One player's stat from an already-fetched basketball or hockey box score. */
export function boxStatFor(sport: string, groups: EspnStatGroup[], playerName: string, propType: string, league?: string): BoxStat {
  const kind = pathFor(sport, league)?.sport;
  if (kind === "basketball") return basketballBoxStat(groups, playerName, propType);
  if (kind === "hockey") return hockeyBoxStat(groups, playerName, propType);
  return { kind: "unreadable", reason: `no whole-box reader for ${sport}` };
}

/** Read a single completed-game stat for a player from the box score. */
export async function fetchPlayerGameStat(
  sport: string,
  eventId: string,
  playerName: string,
  propType: string,
  league?: string,
): Promise<BoxStat> {
  const path = pathFor(sport, league);
  if (!path) return { kind: "unavailable", reason: `no ESPN path for ${sport}` };
  const url = `https://site.api.espn.com/apis/site/v2/sports/${path.sport}/${path.league}/summary?event=${eventId}`;
  const data = await fetchJson<EspnSummary>(url);
  if (!data) return { kind: "unavailable", reason: "the ESPN box score couldn't be fetched" };
  const teams = data.boxscore?.players;
  if (!teams) return { kind: "unavailable", reason: "the ESPN box score has no player stats yet" };

  if (path.sport === "football") return footballBoxStat(teams.flatMap((t) => t.statistics ?? []), playerName, propType);
  if (path.sport === "basketball") return basketballBoxStat(teams.flatMap((t) => t.statistics ?? []), playerName, propType);
  if (path.sport === "hockey") return hockeyBoxStat(teams.flatMap((t) => t.statistics ?? []), playerName, propType);

  const matchers = STAT_MATCHERS[propType.toLowerCase()];
  if (!matchers) return { kind: "unreadable", reason: `no box-score column for ${propType}` };

  for (const team of teams) {
    for (const group of team.statistics ?? []) {
      const labels = (group.labels ?? group.names ?? group.keys ?? []).map((l) =>
        l.toLowerCase(),
      );
      const statIdx = labels.findIndex((l) => matchers.some((m) => l === m || l.includes(m)));
      if (statIdx < 0) continue;
      for (const ath of group.athletes ?? []) {
        if (ath.athlete?.displayName && nameMatches(ath.athlete.displayName, playerName)) {
          const raw = ath.stats?.[statIdx];
          if (raw == null) continue;
          const num = parseBoxNumber(raw);
          if (num != null) return { kind: "stat", value: num };
        }
      }
    }
  }
  return { kind: "absent" };
}
