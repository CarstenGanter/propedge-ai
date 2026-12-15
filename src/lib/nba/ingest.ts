import "server-only";
import { prisma } from "@/lib/db/client";
import { getSettings } from "@/lib/settings";
import { hasKey } from "@/lib/providers/config";
import { estimateCredits, filterEventsForSlate, listEvents, notStartedYet } from "@/lib/providers/live/theOddsApi";
import { getOddsCredits, recordOddsCredits, releaseLock, tryAcquireLock } from "@/lib/providerCache";
import { withCreditKind } from "@/lib/creditLedger";
import { ingestOddsPropsForSport } from "@/lib/oddsIngest";
import { generatePicksForDate, type GenerationSummary } from "@/lib/generate";
import { ledgerSlateFetch, mergePreviousFetch, previousSlateFetch, refetchBlock, type PreviousFetch } from "@/lib/nfl/fetchGuard";
import { PROP_TYPES } from "@/types";
import { findNbaGame, getNbaSlate } from "./schedule";
import { NBA_DEFAULT_MARKETS, NBA_DEFAULT_MAX_GAMES, toNbaSlateDate } from "./slate";

const NBA_SLATE_LOCK_KEY = "lock:nba:slate-fetch";
const NBA_SLATE_LOCK_TTL_MS = 10 * 60_000;

export interface NbaFetchOptions {
  markets?: string[];
  maxGames?: number;
  /** Optional ESPN game eventIds to target specific matchups (e.g. games with newly Out starters). */
  selectedGameIds?: string[];
  allowRefetch?: boolean;
}

export interface NbaFetchEstimate {
  date: string;
  gamesOnSlate: number;
  gamesPriced: number;
  gamesToFetch: number;
  markets: string[];
  credits: number;
  creditsKnownRemaining: number | null;
  creditsAfter: number | null;
  floor: number;
  allowed: boolean;
  reason?: string;
  previousFetch: { at: string; games: number } | null;
  refetchBlocked: boolean;
}

export function sanitizeNbaMarkets(markets?: string[]): string[] {
  if (!markets || markets.length === 0) return [...NBA_DEFAULT_MARKETS];
  const valid = markets.filter((m) => PROP_TYPES.NBA.includes(m));
  return valid.length > 0 ? valid : [...NBA_DEFAULT_MARKETS];
}

export function sanitizeNbaMaxGames(maxGames?: number): number {
  if (maxGames == null || !Number.isFinite(maxGames)) return NBA_DEFAULT_MAX_GAMES;
  return Math.max(1, Math.min(15, Math.round(maxGames)));
}

async function storedNbaSlateFetch(date: string, eventIds?: string[]): Promise<PreviousFetch | null> {
  const day = Date.parse(`${date}T00:00:00Z`);
  const quotes = await prisma.oddsQuote.findMany({
    where: {
      fetchKind: "slate",
      sportKey: "basketball_nba",
      ...(eventIds && eventIds.length > 0 ? { eventId: { in: eventIds } } : {}),
      commenceTime: { gte: new Date(day - 86_400_000), lte: new Date(day + 2 * 86_400_000) },
    },
    select: { eventId: true, commenceTime: true, fetchedAt: true },
  });
  return previousSlateFetch(quotes, date, toNflOrNbaDate(toNbaSlateDate));
}

function toNflOrNbaDate(fn: (d: Date | string) => string) {
  return fn;
}

/** Free: compute exact Odds API credits for tonight's NBA slate before spending anything. */
export async function estimateNbaFetch(date: string, opts?: NbaFetchOptions): Promise<NbaFetchEstimate> {
  const settings = await getSettings();
  const markets = sanitizeNbaMarkets(opts?.markets);
  const maxGames = sanitizeNbaMaxGames(opts?.maxGames);
  const floor = settings.oddsCreditFloor;
  const slate = await getNbaSlate(date);

  const base: NbaFetchEstimate = {
    date,
    gamesOnSlate: slate.length,
    gamesPriced: 0,
    gamesToFetch: 0,
    markets,
    credits: 0,
    creditsKnownRemaining: (await getOddsCredits())?.remaining ?? null,
    creditsAfter: null,
    floor,
    allowed: false,
    previousFetch: null,
    refetchBlocked: false,
  };

  if (!hasKey("ODDS_API_KEY")) return { ...base, reason: "No ODDS_API_KEY set in .env" };
  if (slate.length === 0) return { ...base, reason: `No NBA games on ${date}` };

  const listed = await listEvents(process.env.ODDS_API_KEY!, "NBA"); // free (0 credits)
  await recordOddsCredits(listed.status.remaining, listed.status.used);
  const remaining = listed.status.remaining ?? base.creditsKnownRemaining;

  const selectedSet = opts?.selectedGameIds?.length ? new Set(opts.selectedGameIds) : null;
  const targetGames = selectedSet ? slate.filter((g) => selectedSet.has(g.eventId)) : slate;

  const pricedAll = notStartedYet(
    filterEventsForSlate(
      listed.events.map((e) => ({ ...e, commence_time: e.commenceTime })),
      date,
      toNbaSlateDate,
    ),
  );
  const priced = selectedSet
    ? pricedAll.filter((e) => findNbaGame(targetGames, e.homeTeam, e.awayTeam) != null)
    : pricedAll;
  const gamesToFetch = selectedSet ? priced.length : Math.min(priced.length, maxGames);
  const credits = estimateCredits(gamesToFetch, markets.length);
  const creditsAfter = remaining != null ? remaining - credits : null;

  const est: NbaFetchEstimate = {
    ...base,
    gamesPriced: priced.length,
    gamesToFetch,
    credits,
    creditsKnownRemaining: remaining,
    creditsAfter,
    allowed: gamesToFetch > 0 && (creditsAfter == null || creditsAfter >= floor),
  };

  if (!listed.status.ok) est.reason = listed.status.error ?? "The Odds API request failed";
  else if (priced.length === 0)
    est.reason = selectedSet
      ? "None of the selected NBA games are upcoming on The Odds API (already tipped off, or not posted yet)"
      : "The Odds API lists no upcoming NBA games for this date (already tipped off, or not posted yet)";
  else if (!est.allowed) est.reason = `Would leave ${creditsAfter} credits, below your floor of ${floor}`;

  const ledgerRows = await prisma.creditSpend.findMany({
    where: {
      kind: "slate",
      status: 200,
      at: { gte: new Date(Date.parse(`${date}T00:00:00Z`) - 3 * 86_400_000) },
    },
    select: { endpoint: true, status: true, at: true },
  });
  const pricedIds = priced.map((e) => e.id);
  const previous = mergePreviousFetch(
    await storedNbaSlateFetch(date, selectedSet ? pricedIds : undefined),
    ledgerSlateFetch(ledgerRows, pricedIds),
  );
  est.previousFetch = previous ? { at: previous.at.toISOString(), games: previous.games } : null;
  const block = refetchBlock(previous, Boolean(opts?.allowRefetch));
  if (block && est.allowed) {
    est.allowed = false;
    est.refetchBlocked = true;
    est.reason = block;
  }
  return est;
}

export interface NbaIngestSummary {
  ok: boolean;
  date: string;
  skipped: boolean;
  reason?: string;
  gamesOnSlate: number;
  estimate: NbaFetchEstimate | null;
  propsImported: number;
  creditsRemaining: number | null;
  picks: GenerationSummary | null;
  underdogPricesReal?: boolean | null;
  error?: string;
}

/** Paid (Odds API): fetch NBA props (10-bookmaker list incl. Underdog & PrizePicks) + rank NBA board. */
export async function ingestNbaSlate(date: string, opts?: NbaFetchOptions): Promise<NbaIngestSummary> {
  const slate = await getNbaSlate(date);
  const summary: NbaIngestSummary = {
    ok: true,
    date,
    skipped: false,
    gamesOnSlate: slate.length,
    estimate: null,
    propsImported: 0,
    creditsRemaining: null,
    picks: null,
  };

  const locked = !(await tryAcquireLock(NBA_SLATE_LOCK_KEY, `nba slate ${date}`, NBA_SLATE_LOCK_TTL_MS));
  if (locked) {
    return {
      ...summary,
      ok: false,
      skipped: true,
      reason: "Another NBA props fetch is running right now — try again in a minute.",
    };
  }

  try {
    const estimate = await estimateNbaFetch(date, opts);
    summary.estimate = estimate;
    summary.creditsRemaining = estimate.creditsKnownRemaining;
    if (estimate.allowed) {
      const selectedSet = opts?.selectedGameIds?.length ? new Set(opts.selectedGameIds) : null;
      const targetGames = selectedSet ? slate.filter((g) => selectedSet.has(g.eventId)) : slate;
      const r = await withCreditKind("slate", () =>
        ingestOddsPropsForSport("NBA", {
          maxEvents: estimate.gamesToFetch,
          slateDate: date,
          toSlate: toNbaSlateDate,
          propTypes: estimate.markets,
          gameIdResolver: (home, away) => findNbaGame(slate, home, away)?.eventId ?? null,
          eventFilter: selectedSet
            ? (ev) => findNbaGame(targetGames, ev.home_team, ev.away_team) != null
            : undefined,
        }),
      );
      summary.propsImported = r.imported;
      summary.creditsRemaining = r.creditsRemaining ?? summary.creditsRemaining;
      summary.underdogPricesReal = r.underdogPricesReal;
      if (r.error) summary.error = r.error;
    } else {
      summary.reason = estimate.reason;
    }
  } finally {
    await releaseLock(NBA_SLATE_LOCK_KEY);
  }

  // Re-rank NBA ONLY when we actually imported fresh props (never on a blocked/skipped fetch).
  if (summary.estimate?.allowed && summary.propsImported > 0) {
    summary.picks = await generatePicksForDate(date, { sport: "NBA" });
  }
  return summary;
}
