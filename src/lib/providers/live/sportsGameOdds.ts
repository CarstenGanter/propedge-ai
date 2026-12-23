import type { Sport } from "@/types";
import { buildConsensus, favouredSide, type RawQuote } from "@/lib/analysis/marketConsensus";
import type {
  FetchedQuote,
  FetchPropsResult,
  NormalizedProp,
  OddsApiStatus,
  VenueLines,
} from "./theOddsApi";

/**
 * SportsGameOdds API v2 client ($0 Amateur tier: 2,500 event objects/month).
 *
 * Unlike The Odds API (which charges 1 credit per game × market × region),
 * SportsGameOdds bills 1 object per event regardless of how many markets or
 * bookmakers are returned. On the free tier that was FanDuel, DraftKings,
 * BetMGM, Caesars, ESPN BET and Bovada (NBA, NFL and NHL, 2026-12-22): no
 * PrizePicks, Underdog or exchanges. Once a game starts its prices are in-play.
 *
 * Docs: https://sportsgameodds.com/docs/
 */

const SGO_BASE = "https://api.sportsgameodds.com/v2";

const LEAGUE_ID: Partial<Record<Sport, string>> = {
  NBA: "NBA",
  NFL: "NFL",
  MLB: "MLB",
  NHL: "NHL",
  NCAAB: "NCAAB",
  WNBA: "WNBA",
};

/** Normalize SportsGameOdds bookmaker keys to PropEdge's canonical bookProfiles.ts keys. */
const BOOK_ALIAS: Record<string, string> = {
  fanduel: "fanduel",
  draftkings: "draftkings",
  pinnacle: "pinnacle",
  novig: "novig",
  prophetx: "prophetx",
  betmgm: "betmgm",
  caesars: "williamhill_us",
  williamhill_us: "williamhill_us",
  espnbet: "espnbet",
  betrivers: "betrivers",
  fanatics: "fanatics",
  bet365: "bet365",
  betonline: "betonlineag",
  betonlineag: "betonlineag",
  bovada: "bovada",
  hardrockbet: "hardrockbet",
  hardrock: "hardrockbet",
  fliff: "fliff",
  prizepicks: "prizepicks",
  underdog: "underdog",
  underdogfantasy: "underdog",
  sleeper: "sleeper",
  chalkboard: "chalkboard",
  betr: "betr",
};

const STAT_ID_TO_PROP: Record<string, Record<string, string>> = {
  NBA: {
    points: "Points",
    rebounds: "Rebounds",
    assists: "Assists",
    "points+rebounds+assists": "Pts+Reb+Ast",
    threePointersMade: "3-Pointers Made",
    "blocks+steals": "Steals+Blocks",
    "steals+blocks": "Steals+Blocks",
  },
  WNBA: {
    points: "Points",
    rebounds: "Rebounds",
    assists: "Assists",
    "points+rebounds+assists": "Pts+Reb+Ast",
    threePointersMade: "3-Pointers Made",
    "blocks+steals": "Steals+Blocks",
  },
  NCAAB: {
    points: "Points",
    rebounds: "Rebounds",
    assists: "Assists",
    "points+rebounds+assists": "Pts+Reb+Ast",
    threePointersMade: "3-Pointers Made",
  },
  NFL: {
    passing_yards: "Passing Yards",
    rushing_yards: "Rushing Yards",
    receiving_yards: "Receiving Yards",
    receiving_receptions: "Receptions",
    passing_touchdowns: "Pass TDs",
    passing_completions: "Completions",
    "rushing+receiving_yards": "Rush+Rec Yards",
    rushing_receiving_yards: "Rush+Rec Yards",
    passing_attempts: "Pass Attempts",
    rushing_attempts: "Rush Attempts",
  },
  MLB: {
    batting_bases: "Total Bases",
    totalBases: "Total Bases",
    batting_hits: "Hits",
    pitching_strikeouts: "Strikeouts",
    batting_RBI: "RBIs",
    batting_runs: "Runs",
  },
  NHL: {
    // Checked against /v2/stats on 2026-12-22: "points" is a hockey team's score,
    // so a player's "points" are goals; hockey points are "goals+assists".
    shots_onGoal: "Shots on Goal",
    points: "Goals",
    "goals+assists": "Points",
    assists: "Assists",
    goalie_saves: "Saves",
  },
};

export interface SgoBookmakerQuote {
  odds?: string | number | null;
  overUnder?: string | number | null;
  line?: string | number | null;
  available?: boolean;
  lastUpdatedAt?: string;
}

export interface SgoOddEntry {
  oddID?: string;
  statID?: string;
  statEntityID?: string;
  periodID?: string;
  betTypeID?: string;
  sideID?: string;
  bookOverUnder?: string | number | null;
  fairOverUnder?: string | number | null;
  byBookmaker?: Record<string, SgoBookmakerQuote>;
}

export interface SgoPlayerInfo {
  playerID?: string;
  name?: string;
  firstName?: string;
  lastName?: string;
}

export interface SgoTeamInfo {
  names?: { long?: string; medium?: string; short?: string };
  name?: string;
}

export interface SgoEvent {
  eventID?: string;
  leagueID?: string;
  status?: { startsAt?: string; started?: boolean; ended?: boolean };
  teams?: { home?: SgoTeamInfo; away?: SgoTeamInfo };
  players?: Record<string, SgoPlayerInfo>;
  odds?: Record<string, SgoOddEntry>;
}

export function sportsGameOddsSupportsSport(sport: Sport): boolean {
  return sport in LEAGUE_ID;
}

function normalizeBookKey(raw: string): string {
  const k = raw.trim().toLowerCase().replace(/[\s_-]+/g, "");
  return BOOK_ALIAS[k] ?? raw.trim().toLowerCase();
}

function parseAmericanOdds(raw: string | number | null | undefined): number | null {
  if (raw == null) return null;
  const n = typeof raw === "number" ? raw : Number(String(raw).trim());
  if (!Number.isFinite(n) || (n > -100 && n < 100)) return null;
  return n;
}

function parseNumericLine(raw: string | number | null | undefined): number | null {
  if (raw == null) return null;
  const n = typeof raw === "number" ? raw : Number(String(raw).trim());
  return Number.isFinite(n) ? n : null;
}

function teamName(info?: SgoTeamInfo): string {
  return info?.names?.long ?? info?.names?.medium ?? info?.name ?? info?.names?.short ?? "Unknown";
}

function resolvePlayerName(entityId: string, players?: Record<string, SgoPlayerInfo>): string {
  const rec = players?.[entityId];
  if (rec?.name && rec.name.trim()) return rec.name.trim();
  if (rec?.firstName || rec?.lastName) {
    return [rec.firstName, rec.lastName].filter(Boolean).join(" ").trim();
  }
  // Fallback: turn "LEBRON_JAMES_1_NBA" → "Lebron James"
  const parts = entityId.split("_").filter((p) => !/^\d+$/.test(p) && !/^(NBA|NFL|MLB|NHL|WNBA|NCAAB)$/i.test(p));
  if (parts.length === 0) return entityId;
  return parts
    .map((w) => (w.length > 0 ? w[0].toUpperCase() + w.slice(1).toLowerCase() : w))
    .join(" ");
}

function venueLine(quotes: RawQuote[], book: string): number | undefined {
  const lines = quotes.filter((q) => q.book === book).map((q) => q.line);
  if (lines.length === 0) return undefined;
  lines.sort((a, b) => a - b);
  return lines[Math.floor(lines.length / 2)];
}

/**
 * Pure parser: converts SportsGameOdds v2 event objects into PropEdge's standard
 * `NormalizedProp[]` and `FetchedQuote[]`, using the exact same `buildConsensus`
 * engine (now with Novig, ProphetX, Pinnacle, Sleeper, Chalkboard, and Betr weights).
 */
export function parseSportsGameOddsEvents(
  events: SgoEvent[],
  sport: Sport,
  opts?: { propTypes?: string[]; asOf?: number },
): { props: NormalizedProp[]; quotes: FetchedQuote[]; pricedEvents: { home: string; away: string }[] } {
  const statMap = STAT_ID_TO_PROP[sport] ?? {};
  const allowedPropTypes = opts?.propTypes?.length ? new Set(opts.propTypes) : null;
  const props: NormalizedProp[] = [];
  const allQuotes: FetchedQuote[] = [];
  const pricedEvents: { home: string; away: string }[] = [];
  const sportKey = `sgo_${sport.toLowerCase()}`;

  for (const ev of events) {
    if (!ev.odds) continue;
    const homeTeam = teamName(ev.teams?.home);
    const awayTeam = teamName(ev.teams?.away);
    const commenceTime = ev.status?.startsAt ?? new Date().toISOString();
    const eventId = ev.eventID ?? `${awayTeam}@${homeTeam}`;

    // Group over/under quotes by (playerName || propType) → (book || line)
    const grouped = new Map<
      string,
      {
        playerName: string;
        propType: string;
        pairs: Map<string, { book: string; line: number; over: number | null; under: number | null; lastUpdate?: string }>;
      }
    >();

    for (const odd of Object.values(ev.odds)) {
      if (!odd || odd.betTypeID !== "ou") continue;
      if (odd.periodID && odd.periodID !== "game") continue;
      const entity = odd.statEntityID;
      if (!entity || entity === "all" || entity === "home" || entity === "away") continue;
      const propType = odd.statID ? statMap[odd.statID] : undefined;
      if (!propType) continue;
      if (allowedPropTypes && !allowedPropTypes.has(propType)) continue;
      const side = odd.sideID?.toLowerCase();
      if (side !== "over" && side !== "under") continue;

      const playerName = resolvePlayerName(entity, ev.players);
      const groupKey = `${playerName}||${propType}`;
      let group = grouped.get(groupKey);
      if (!group) {
        group = { playerName, propType, pairs: new Map() };
        grouped.set(groupKey, group);
      }

      const fallbackLine = parseNumericLine(odd.bookOverUnder ?? odd.fairOverUnder);

      for (const [rawBook, bq] of Object.entries(odd.byBookmaker ?? {})) {
        if (!bq || bq.available === false) continue;
        const book = normalizeBookKey(rawBook);
        const line = parseNumericLine(bq.overUnder ?? bq.line) ?? fallbackLine;
        if (line == null) continue;
        const price = parseAmericanOdds(bq.odds);

        const pairKey = `${book}||${line}`;
        const slot = group.pairs.get(pairKey) ?? {
          book,
          line,
          over: null,
          under: null,
          lastUpdate: bq.lastUpdatedAt,
        };
        if (side === "over" && price != null) slot.over = price;
        if (side === "under" && price != null) slot.under = price;
        if (bq.lastUpdatedAt && (!slot.lastUpdate || bq.lastUpdatedAt > slot.lastUpdate)) {
          slot.lastUpdate = bq.lastUpdatedAt;
        }
        group.pairs.set(pairKey, slot);
      }
    }

    let eventProducedProps = 0;
    for (const group of grouped.values()) {
      const rawQuotes: RawQuote[] = [...group.pairs.values()].map((p) => ({
        book: p.book,
        line: p.line,
        over: p.over,
        under: p.under,
        lastUpdate: p.lastUpdate,
      }));
      if (rawQuotes.length === 0) continue;

      for (const q of rawQuotes) {
        allQuotes.push({
          ...q,
          sportKey,
          eventId,
          commenceTime,
          homeTeam,
          awayTeam,
          playerName: group.playerName,
          propType: group.propType,
        });
      }

      const { model, quotes } = buildConsensus(group.propType, rawQuotes, { asOf: opts?.asOf });
      if (!model) continue;

      const venues: VenueLines = {
        underdog: venueLine(rawQuotes, "underdog"),
        prizepicks: venueLine(rawQuotes, "prizepicks"),
      };

      props.push({
        playerName: group.playerName,
        propType: group.propType,
        direction: favouredSide(model, venues.prizepicks ?? venues.underdog ?? model.referenceLine),
        line: model.referenceLine,
        projection: Math.round(model.fairLine * 10) / 10,
        noVigProbOver: Math.round(model.pOverAtReference * 1000) / 1000,
        bookCount: model.groups,
        comparableLines: [...new Set(quotes.filter((q) => q.status === "used").map((q) => q.line))],
        homeTeam,
        awayTeam,
        commenceTime,
        league: sport,
        consensus: model,
        quotes,
        venues,
      });
      eventProducedProps++;
    }

    if (eventProducedProps > 0) {
      pricedEvents.push({ home: homeTeam, away: awayTeam });
    }
  }

  return { props, quotes: allQuotes, pricedEvents };
}

/**
 * Live fetch from SportsGameOdds API v2.
 * Uses 1 object per event returned (regardless of markets/books).
 * Defensive: returns empty props + status.error instead of throwing.
 */
export async function fetchSportsGameOddsProps(
  apiKey: string,
  sport: Sport,
  opts?: {
    maxEvents?: number;
    propTypes?: string[];
    slateDate?: string;
    toSlate?: (iso: string) => string;
    eventFilter?: (event: { commence_time: string; home_team: string; away_team: string }) => boolean;
    startsAfter?: string;
    startsBefore?: string;
  },
): Promise<FetchPropsResult> {
  const leagueID = LEAGUE_ID[sport];
  const sportKey = `sgo_${sport.toLowerCase()}`;
  if (!leagueID) {
    return {
      status: { ok: false, remaining: null, used: null, error: `SportsGameOdds does not support ${sport}` },
      props: [],
      events: 0,
      pricedEvents: [],
      sportKey,
      quotes: [],
      failedEvents: [],
    };
  }

  const params = new URLSearchParams({
    leagueID,
    oddsAvailable: "true",
    ended: "false",
    started: "false",
    limit: String(Math.min(50, Math.max(1, opts?.maxEvents ?? 15))),
  });
  if (opts?.startsAfter) params.set("startsAfter", opts.startsAfter);
  if (opts?.startsBefore) params.set("startsBefore", opts.startsBefore);

  try {
    const res = await fetch(`${SGO_BASE}/events?${params.toString()}`, {
      headers: {
        "x-api-key": apiKey.trim(),
        Accept: "application/json",
      },
      cache: "no-store",
      signal: AbortSignal.timeout(15_000),
    });

    const remainingHeader =
      res.headers.get("x-objects-remaining") ?? res.headers.get("x-ratelimit-remaining");
    const usedHeader = res.headers.get("x-objects-used");
    const remaining = remainingHeader != null && Number.isFinite(Number(remainingHeader))
      ? Number(remainingHeader)
      : null;
    const used = usedHeader != null && Number.isFinite(Number(usedHeader)) ? Number(usedHeader) : null;

    if (!res.ok) {
      const text = await res.text().catch(() => "");
      return {
        status: {
          ok: false,
          remaining,
          used,
          error: `SportsGameOdds HTTP ${res.status}: ${text.slice(0, 160)}`,
        },
        props: [],
        events: 0,
        pricedEvents: [],
        sportKey,
        quotes: [],
        failedEvents: [],
      };
    }

    const body = (await res.json()) as { success?: boolean; data?: SgoEvent[]; error?: string };
    let events = Array.isArray(body.data) ? body.data : [];
    if (opts?.slateDate && opts.toSlate) {
      events = events.filter((e) => e.status?.startsAt && opts.toSlate!(e.status.startsAt) === opts.slateDate);
    }
    if (opts?.eventFilter) {
      events = events.filter((e) =>
        opts.eventFilter!({
          commence_time: e.status?.startsAt ?? "",
          home_team: teamName(e.teams?.home),
          away_team: teamName(e.teams?.away),
        }),
      );
    }
    const parsed = parseSportsGameOddsEvents(events, sport, { propTypes: opts?.propTypes });
    const status: OddsApiStatus = {
      ok: true,
      remaining,
      used,
      error: body.error,
    };

    return {
      status,
      props: parsed.props,
      events: events.length,
      pricedEvents: parsed.pricedEvents,
      sportKey,
      quotes: parsed.quotes,
      failedEvents: [],
    };
  } catch (err) {
    return {
      status: {
        ok: false,
        remaining: null,
        used: null,
        error: err instanceof Error ? err.message : "SportsGameOdds request failed",
      },
      props: [],
      events: 0,
      pricedEvents: [],
      sportKey,
      quotes: [],
      failedEvents: [],
    };
  }
}
