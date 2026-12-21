import type { Direction, Sport } from "@/types";
import { buildConsensus, favouredSide, type BookQuote, type ConsensusModel, type RawQuote } from "@/lib/analysis/marketConsensus";
import { PICKEM_PROP_BOOKMAKERS, oddsTargetQuery, type OddsTarget } from "./oddsBooks";
import { reportOddsApiCall } from "./oddsApiLedger";

/**
 * The Odds API (v4) client for player props.
 *
 * Player props are event-specific markets, so we: (1) list events for a sport,
 * (2) request player-prop markets per event, then (3) de-vig the Over/Under
 * prices into a fair probability per side. Everything is defensive — network or
 * plan errors return empty results rather than throwing.
 *
 * Docs: https://the-odds-api.com/liveapi/guides/v4/
 */

const BASE = "https://api.the-odds-api.com/v4";

/** Our sport → The Odds API sport key. */
const SPORT_KEY: Partial<Record<Sport, string>> = {
  NFL: "americanfootball_nfl",
  NBA: "basketball_nba",
  NCAAB: "basketball_ncaab",
  MLB: "baseball_mlb",
  WNBA: "basketball_wnba",
  NHL: "icehockey_nhl",
  Soccer: "soccer_usa_mls",
};

/**
 * "Soccer" spans multiple competitions, each a separate Odds API sport key. We
 * pull player props from all of them and tag each prop with its competition so
 * World Cup props sit alongside MLS in the Soccer category. World Cup is listed
 * first so it's prioritized while it's in season.
 */
interface Competition {
  sportKey: string;
  label: string;
}
const SOCCER_COMPETITIONS: Competition[] = [
  { sportKey: "soccer_fifa_world_cup", label: "World Cup" },
  { sportKey: "soccer_usa_mls", label: "MLS" },
];

/** All competitions to pull for a sport (soccer → several; others → one). */
function competitionsForSport(sport: Sport): Competition[] {
  if (sport === "Soccer") return SOCCER_COMPETITIONS;
  const key = SPORT_KEY[sport];
  return key ? [{ sportKey: key, label: sport }] : [];
}

/** Our propType → The Odds API market key, per sport family. */
const MARKET_KEYS: Record<string, Record<string, string>> = {
  basketball: {
    Points: "player_points",
    Rebounds: "player_rebounds",
    Assists: "player_assists",
    "Pts+Reb+Ast": "player_points_rebounds_assists",
    "3-Pointers Made": "player_threes",
    "Steals+Blocks": "player_blocks_steals",
  },
  americanfootball: {
    "Passing Yards": "player_pass_yds",
    "Rushing Yards": "player_rush_yds",
    "Receiving Yards": "player_reception_yds",
    Receptions: "player_receptions",
    "Pass TDs": "player_pass_tds",
    Completions: "player_pass_completions",
    "Rush+Rec Yards": "player_rush_reception_yds",
    "Pass Attempts": "player_pass_attempts",
    "Rush Attempts": "player_rush_attempts",
  },
  baseball: {
    "Total Bases": "batter_total_bases",
    Hits: "batter_hits",
    Strikeouts: "pitcher_strikeouts",
    RBIs: "batter_rbis",
    Runs: "batter_runs_scored",
    "Hits+Runs+RBIs": "batter_hits_runs_rbis",
  },
  icehockey: {
    "Shots on Goal": "player_shots_on_goal",
    Points: "player_points",
    Goals: "player_goals",
    Assists: "player_assists",
    Saves: "player_total_saves",
    "Blocked Shots": "player_blocked_shots",
  },
  soccer: {
    Shots: "player_shots",
    "Shots on Target": "player_shots_on_target",
    "Goals + Assists": "player_goals",
  },
};

function sportFamily(sportKey: string): string {
  return sportKey.split("_")[0];
}

/** propType label for a given Odds API market key (reverse lookup). */
/**
 * Alternate-line ladders: several lines per player, Over only at most books.
 * Stored for fitting the consensus spread (the σ task), never turned into
 * props. One credit per game per market; add others once their cost is
 * approved. Receiving yards verified against the live feed 2026-10-17;
 * rushing yards approved 2026-10-26, first used on the 2026-11-01 fetch.
 */
export const ALT_MARKET_KEYS: Record<string, Record<string, string>> = {
  americanfootball: {
    "Receiving Yards": "player_reception_yds_alternate",
    "Rushing Yards": "player_rush_yds_alternate",
  },
};

function propTypeForMarket(sportKey: string, marketKey: string): string | null {
  for (const table of [MARKET_KEYS, ALT_MARKET_KEYS]) {
    const fam = table[sportFamily(sportKey)] ?? {};
    for (const [label, key] of Object.entries(fam)) if (key === marketKey) return label;
  }
  return null;
}

export function oddsApiSupportsSport(sport: string): boolean {
  return sport in SPORT_KEY;
}

/** Odds API market keys for a subset of a sport's prop types (unknown labels dropped). */
export function marketKeysForPropTypes(sport: Sport, propTypes: string[]): string[] {
  const comps = competitionsForSport(sport);
  if (comps.length === 0) return [];
  const fam = MARKET_KEYS[sportFamily(comps[0].sportKey)] ?? {};
  const keys: string[] = [];
  for (const label of propTypes) {
    const key = fam[label];
    if (key && !keys.includes(key)) keys.push(key);
  }
  return keys;
}

/**
 * Credit cost of pulling player props: The Odds API charges one credit per
 * market per region for each event-odds call (the events listing is free).
 */
export function estimateCredits(games: number, markets: number, regions = 1): number {
  return Math.max(0, games) * Math.max(0, markets) * Math.max(1, regions);
}

/** Keep only events that kick off on the given slate date (per the supplied date mapper). */
/**
 * Events that have not kicked off yet (pure). Props are bought to bet before
 * the game; once it starts, the feed carries live in-game lines, which are
 * useless here and cost the same. This used to keep anything that started in
 * the last three hours, so fetching a Sunday slate after the early kickoffs
 * bought every in-progress game too — 13 games instead of 5 on 2026-10-04.
 */
export function notStartedYet<T extends { commence_time: string }>(events: T[], now = Date.now()): T[] {
  return events.filter((e) => Date.parse(e.commence_time) > now);
}

export function filterEventsForSlate<T extends { commence_time: string }>(
  events: T[],
  slateDate: string,
  toSlate: (iso: string) => string,
): T[] {
  return events.filter((e) => toSlate(e.commence_time) === slateDate);
}

// ---- odds math ----

/** American odds → implied probability (includes vig). */
export function americanToProb(price: number): number {
  return price > 0 ? 100 / (price + 100) : -price / (-price + 100);
}

/** Remove the vig from a two-way market → fair P(over). */
export function noVigProbOver(overPrice: number, underPrice: number): number {
  const o = americanToProb(overPrice);
  const u = americanToProb(underPrice);
  const total = o + u;
  return total > 0 ? o / total : 0.5;
}

// ---- fetch ----

interface FetchResult<T> {
  data: T | null;
  remaining: number | null;
  used: number | null;
  /** Credits this request cost (x-requests-last). */
  last: number | null;
  status: number;
  error?: string;
}

async function fetchJson<T>(url: string, timeoutMs = 9000): Promise<FetchResult<T>> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  let result: FetchResult<T>;
  try {
    const res = await fetch(url, { signal: controller.signal, cache: "no-store" });
    const remaining = numHeader(res.headers.get("x-requests-remaining"));
    const used = numHeader(res.headers.get("x-requests-used"));
    const last = numHeader(res.headers.get("x-requests-last"));
    result = res.ok
      ? { data: (await res.json()) as T, remaining, used, last, status: res.status }
      : { data: null, remaining, used, last, status: res.status, error: await safeText(res) };
  } catch (e) {
    result = { data: null, remaining: null, used: null, last: null, status: 0, error: String(e) };
  } finally {
    clearTimeout(timer);
  }
  // Log the spend only once the body is in hand and the abort timer is off: a
  // slow ledger write inside the window could abort a request already paid for.
  await reportOddsApiCall({ url, credits: result.last, remaining: result.remaining, status: result.status });
  return result;
}

function numHeader(v: string | null): number | null {
  if (v == null) return null;
  const n = Number(v);
  return Number.isNaN(n) ? null : n;
}
async function safeText(res: Response): Promise<string> {
  try {
    return (await res.text()).slice(0, 300);
  } catch {
    return `HTTP ${res.status}`;
  }
}

interface OddsEvent {
  id: string;
  commence_time: string;
  home_team: string;
  away_team: string;
}

interface OddsOutcome {
  name: string; // "Over" | "Under"
  description?: string; // player name
  price: number;
  point?: number;
}
interface OddsMarket {
  key: string;
  outcomes: OddsOutcome[];
  last_update?: string;
}
interface OddsBookmaker {
  key: string;
  title: string;
  markets: OddsMarket[];
  last_update?: string;
}
export interface OddsEventOdds {
  id: string;
  home_team: string;
  away_team: string;
  commence_time: string;
  bookmakers: OddsBookmaker[];
}

export interface OddsApiStatus {
  ok: boolean;
  remaining: number | null;
  used: number | null;
  error?: string;
}

export async function listSports(apiKey: string): Promise<{ status: OddsApiStatus; sports: { key: string; title: string }[] }> {
  const r = await fetchJson<{ key: string; title: string; active: boolean }[]>(
    `${BASE}/sports/?apiKey=${apiKey}`,
  );
  return {
    status: { ok: r.status === 200, remaining: r.remaining, used: r.used, error: r.error },
    sports: (r.data ?? []).filter((s) => s.active).map((s) => ({ key: s.key, title: s.title })),
  };
}

/** The event list (free). A failed request is an error, never "no games". */
async function getEvents(apiKey: string, sportKey: string): Promise<{ events: OddsEvent[]; error?: string }> {
  const r = await fetchJson<OddsEvent[]>(`${BASE}/sports/${sportKey}/events/?apiKey=${apiKey}`);
  if (!r.data) return { events: [], error: `event list failed (${r.status}): ${r.error ?? "no data"}` };
  return { events: r.data };
}

export interface OddsEventSummary {
  id: string;
  commenceTime: string;
  homeTeam: string;
  awayTeam: string;
}

/** Free (0-credit) listing of upcoming events for a sport — used for credit estimates. */
export async function listEvents(
  apiKey: string,
  sport: Sport,
): Promise<{ status: OddsApiStatus; events: OddsEventSummary[] }> {
  const comps = competitionsForSport(sport);
  if (comps.length === 0) {
    return { status: { ok: false, remaining: null, used: null, error: "Unsupported sport" }, events: [] };
  }
  const events: OddsEventSummary[] = [];
  let status: OddsApiStatus = { ok: true, remaining: null, used: null };
  for (const comp of comps) {
    const r = await fetchJson<OddsEvent[]>(`${BASE}/sports/${comp.sportKey}/events/?apiKey=${apiKey}`);
    status = { ok: r.status === 200, remaining: r.remaining, used: r.used, error: r.error };
    for (const e of r.data ?? []) {
      events.push({ id: e.id, commenceTime: e.commence_time, homeTeam: e.home_team, awayTeam: e.away_team });
    }
  }
  return { status, events };
}

/** NFL, NBA, and NHL name their 10 bookmakers (same 1-region cost, includes Underdog & PrizePicks); other sports use a region. */
export function oddsTargetFor(sportKey: string): OddsTarget {
  return sportKey === "americanfootball_nfl" ||
    sportKey === "basketball_nba" ||
    sportKey === "icehockey_nhl"
    ? { bookmakers: PICKEM_PROP_BOOKMAKERS }
    : { regions: "us" };
}

async function getEventProps(
  apiKey: string,
  sportKey: string,
  eventId: string,
  markets: string[],
): Promise<FetchResult<OddsEventOdds>> {
  const url =
    `${BASE}/sports/${sportKey}/events/${eventId}/odds/?apiKey=${apiKey}` +
    `&${oddsTargetQuery(oddsTargetFor(sportKey))}&markets=${markets.join(",")}&oddsFormat=american`;
  return fetchJson<OddsEventOdds>(url);
}

// ---- normalization ----

export interface NormalizedProp {
  playerName: string;
  propType: string;
  direction: Direction; // the market's favored (no-vig) side
  line: number; // consensus line
  projection: number; // market-implied projection nudged toward the lean
  noVigProbOver: number; // 0..1
  bookCount: number;
  comparableLines: number[];
  homeTeam: string;
  awayTeam: string;
  commenceTime: string;
  /** Competition label (e.g. "World Cup", "MLS") — usually the sport, but soccer spans several. */
  league: string;
  /** The multi-book consensus the line and probability came from. */
  consensus?: ConsensusModel;
  /** Every book's quote, with why it was used or excluded. */
  quotes?: BookQuote[];
  /** Lines posted by pick'em venues — compared against the market, never part of it. */
  venues?: VenueLines;
}

/** Pick'em venue lines seen in the feed. Their prices are placeholders; only lines are real. */
export interface VenueLines {
  underdog?: number;
  prizepicks?: number;
}


/** Collapse all books' Over/Under outcomes into one normalized prop per player+market. */
export interface EventQuotes {
  player: string;
  propType: string;
  quotes: RawQuote[];
}

/**
 * Every book's quote for every player prop in one event, with Over and Under
 * paired by player AND line (pure, tested). The previous parser kept one
 * Over/Under slot per player per book, so a book posting two lines could have
 * its Over from one line matched with its Under from another.
 */
export function collectQuotes(event: OddsEventOdds, sportKey: string): EventQuotes[] {
  const out = new Map<string, EventQuotes>();
  for (const book of event.bookmakers ?? []) {
    for (const market of book.markets ?? []) {
      const propType = propTypeForMarket(sportKey, market.key);
      if (!propType) continue;
      const pairs = new Map<string, { player: string; line: number; over?: number; under?: number }>();
      for (const o of market.outcomes ?? []) {
        if (!o.description || o.point == null) continue;
        const k = `${o.description}||${o.point}`;
        const slot = pairs.get(k) ?? { player: o.description, line: o.point };
        if (o.name.toLowerCase() === "over") slot.over = o.price;
        else if (o.name.toLowerCase() === "under") slot.under = o.price;
        pairs.set(k, slot);
      }
      for (const p of pairs.values()) {
        const key = `${p.player}||${propType}`;
        const entry = out.get(key) ?? { player: p.player, propType, quotes: [] };
        entry.quotes.push({
          book: book.key,
          line: p.line,
          over: p.over ?? null,
          under: p.under ?? null,
          lastUpdate: market.last_update ?? book.last_update,
        });
        out.set(key, entry);
      }
    }
  }
  return [...out.values()];
}

/** One book's quote as fetched, with the event it belongs to — a row for the odds store. */
export interface FetchedQuote extends RawQuote {
  sportKey: string;
  eventId: string;
  commenceTime: string;
  homeTeam: string;
  awayTeam: string;
  playerName: string;
  propType: string;
}

/**
 * Every quote in one event, flattened for storage (pure). Includes books with
 * only one side posted and props no sportsbook priced on both sides — the
 * store keeps what was fetched, not just what the consensus used.
 */
export function flattenEventQuotes(event: OddsEventOdds & { id?: string }, sportKey: string, eventId: string): FetchedQuote[] {
  const out: FetchedQuote[] = [];
  for (const e of collectQuotes(event, sportKey)) {
    for (const q of e.quotes) {
      out.push({
        ...q,
        sportKey,
        eventId,
        commenceTime: event.commence_time,
        homeTeam: event.home_team,
        awayTeam: event.away_team,
        playerName: e.player,
        propType: e.propType,
      });
    }
  }
  return out;
}

function venueLine(quotes: RawQuote[], book: string): number | undefined {
  const lines = quotes.filter((q) => q.book === book).map((q) => q.line);
  if (lines.length === 0) return undefined;
  // A venue normally posts one standard line; if several arrive, keep the middle one.
  lines.sort((a, b) => a - b);
  return lines[Math.floor(lines.length / 2)];
}

/**
 * One prop per player and stat, priced from a proper multi-book consensus
 * (marketConsensus.ts). A prop no sportsbook priced on both sides is dropped:
 * there is no market to judge it against.
 */
export function normalizeEvent(event: OddsEventOdds, sportKey: string, league: string): NormalizedProp[] {
  const out: NormalizedProp[] = [];
  for (const e of collectQuotes(event, sportKey)) {
    const { model, quotes } = buildConsensus(e.propType, e.quotes);
    if (!model) continue;
    const pOver = model.pOverAtReference;
    const venues: VenueLines = {
      underdog: venueLine(e.quotes, "underdog"),
      prizepicks: venueLine(e.quotes, "prizepicks"),
    };
    out.push({
      playerName: e.player,
      propType: e.propType,
      // The side worth playing is the one the books favour at the line the
      // venue posts, which can differ from their own lean at their own line.
      direction: favouredSide(model, venues.underdog ?? model.referenceLine),
      line: model.referenceLine,
      projection: Math.round(model.fairLine * 10) / 10,
      noVigProbOver: Math.round(pOver * 1000) / 1000,
      bookCount: model.groups,
      comparableLines: [...new Set(quotes.filter((q) => q.status === "used").map((q) => q.line))],
      homeTeam: event.home_team,
      awayTeam: event.away_team,
      commenceTime: event.commence_time,
      league,
      consensus: model,
      quotes,
      venues,
    });
  }
  return out;
}

export interface FetchPropsResult {
  status: OddsApiStatus;
  props: NormalizedProp[];
  events: number;
  /** Events a paid request actually returned odds for — what credits were spent on. */
  pricedEvents: { home: string; away: string }[];
  sportKey: string;
  /** Every quote fetched, for the odds store. */
  quotes: FetchedQuote[];
  /** Games whose request failed (timeout, HTTP error) — reported even when other games succeeded. */
  failedEvents: { home: string; away: string; error: string }[];
}

export interface FetchPropsOptions {
  /** Max events (games) to pull; each costs `markets × regions` credits. */
  maxEvents?: number;
  /**
   * Only pull events kicking off on this slate date, as mapped by `toSlate`
   * (defaults to the machine-local day). Without it, the next N upcoming events
   * are pulled regardless of date — a credit leak for weekly sports like NFL.
   */
  slateDate?: string;
  toSlate?: (iso: string) => string;
  /** Restrict to these prop types (labels from PROP_TYPES); default = every market for the sport. */
  propTypes?: string[];
  /** Fetch the alternate-line markets instead: quotes only, no props. */
  alternates?: boolean;
  /**
   * Keep only events that pass this test. Applied before any paid request, so
   * an event it rejects costs nothing — the event list is free.
   */
  eventFilter?: (event: { commence_time: string; home_team: string; away_team: string }) => boolean;
  /**
   * Per-event markets: each event buys only these prop types (within
   * `propTypes`, when given). An event that needs none is dropped before the
   * `maxEvents` cap and costs nothing.
   */
  propTypesForEvent?: (event: { commence_time: string; home_team: string; away_team: string }) => string[];
}

function defaultToSlate(iso: string): string {
  const d = new Date(iso);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

/**
 * Fetch & normalize player props for a sport. Caps the number of events to
 * protect API credits (each event is a separate, markets×regions-priced call).
 * Soccer spans several competitions (World Cup, MLS, …); the event cap is split
 * across them so a full slate can't blow the credit budget, and each prop is
 * tagged with its competition.
 */
export async function fetchPlayerProps(
  apiKey: string,
  sport: Sport,
  opts: FetchPropsOptions | number = {},
): Promise<FetchPropsResult> {
  const options: FetchPropsOptions = typeof opts === "number" ? { maxEvents: opts } : opts;
  const maxEvents = options.maxEvents ?? 12;
  const comps = competitionsForSport(sport);
  if (comps.length === 0) {
    return { status: { ok: false, remaining: null, used: null, error: "Unsupported sport" }, props: [], events: 0, pricedEvents: [], sportKey: "", quotes: [], failedEvents: [] };
  }
  const perComp = Math.max(1, Math.floor(maxEvents / comps.length));

  const all: NormalizedProp[] = [];
  const quotes: FetchedQuote[] = [];
  const priced: { home: string; away: string }[] = [];
  let remaining: number | null = null;
  let used: number | null = null;
  const errors: string[] = [];
  const failed: { home: string; away: string; error: string }[] = [];
  let totalEvents = 0;

  for (const comp of comps) {
    const fam = (options.alternates ? ALT_MARKET_KEYS : MARKET_KEYS)[sportFamily(comp.sportKey)] ?? {};
    const marketKeys = options.propTypes
      ? options.propTypes.map((p) => fam[p]).filter((k): k is string => Boolean(k))
      : Object.values(fam);
    if (marketKeys.length === 0) continue;
    const keysFor = (ev: { commence_time: string; home_team: string; away_team: string }) => {
      if (!options.propTypesForEvent) return marketKeys;
      const wanted = new Set(options.propTypesForEvent(ev).map((p) => fam[p]));
      return marketKeys.filter((k) => wanted.has(k));
    };

    const { events, error: listError } = await getEvents(apiKey, comp.sportKey);
    if (listError) errors.push(listError);
    let candidates = notStartedYet(events);
    if (options.slateDate) {
      candidates = filterEventsForSlate(candidates, options.slateDate, options.toSlate ?? defaultToSlate);
    }
    if (options.eventFilter) {
      const keep = options.eventFilter;
      candidates = candidates.filter((e) => keep(e));
    }
    if (options.propTypesForEvent) candidates = candidates.filter((e) => keysFor(e).length > 0);
    const upcoming = candidates.slice(0, perComp);
    totalEvents += upcoming.length;

    for (const ev of upcoming) {
      const evKeys = keysFor(ev);
      const r = await getEventProps(apiKey, comp.sportKey, ev.id, evKeys);
      if (r.remaining != null) remaining = r.remaining;
      if (r.used != null) used = r.used;
      if (r.error || !r.data) {
        const error = r.error ?? `no data (status ${r.status})`;
        failed.push({ home: ev.home_team, away: ev.away_team, error });
        errors.push(`${ev.away_team} @ ${ev.home_team}: ${error}`);
      }
      if (r.data) {
        if (!options.alternates) all.push(...normalizeEvent(r.data, comp.sportKey, comp.label));
        quotes.push(...flattenEventQuotes(r.data, comp.sportKey, ev.id));
        priced.push({ home: ev.home_team, away: ev.away_team });
      }
      // Each event should cost at most one credit per market. If it costs more
      // the billing assumption behind the bookmaker list is wrong: stop before
      // the rest of the slate spends double.
      if (r.last != null && r.last > evKeys.length) {
        errors.push(`Credit regression: one event cost ${r.last} credits for ${evKeys.length} markets — stopped fetching.`);
        break;
      }
    }
  }

  return {
    // Errors are reported even when other games succeeded: a partial fetch, a
    // failed event list or the credit-regression stop must never vanish.
    status: { ok: all.length > 0 || errors.length === 0, remaining, used, error: errors.length ? errors.join("; ") : undefined },
    props: all,
    events: totalEvents,
    pricedEvents: priced,
    sportKey: comps[0].sportKey,
    quotes,
    failedEvents: failed,
  };
}
