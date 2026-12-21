import "server-only";
import { prisma } from "@/lib/db/client";
import { getSettings } from "@/lib/settings";
import { hasKey } from "@/lib/providers/config";
import {
  estimateCredits,
  filterEventsForSlate,
  listEvents,
  notStartedYet,
} from "@/lib/providers/live/theOddsApi";
import {
  getOddsCredits,
  recordOddsCredits,
  releaseLock,
  tryAcquireLock,
} from "@/lib/providerCache";
import { withCreditKind } from "@/lib/creditLedger";
import { ingestOddsPropsForSport } from "@/lib/oddsIngest";
import {
  ledgerSlateFetch,
  mergePreviousFetch,
  previousSlateFetch,
  refetchBlock,
  type PreviousFetch,
} from "@/lib/nfl/fetchGuard";
import { PROP_TYPES } from "@/types";
import { findNhlGame, getNhlSlate } from "./schedule";
import { NHL_DEFAULT_MARKETS, NHL_DEFAULT_MAX_GAMES, toNhlSlateDate } from "./slate";

const NHL_SLATE_LOCK_KEY = "lock:nhl:slate-fetch";
const NHL_SLATE_LOCK_TTL_MS = 10 * 60_000;

export interface NhlFetchOptions {
  markets?: string[];
  maxGames?: number;
  selectedGameIds?: string[];
  allowRefetch?: boolean;
}

export interface NhlIngestSummary {
  ok: boolean;
  date: string;
  skipped: boolean;
  reason?: string;
  gamesOnSlate: number;
  propsImported: number;
  creditsRemaining: number | null;
  refetchBlocked?: boolean;
  error?: string;
}

function sanitizeNhlMarkets(markets?: string[]): string[] {
  if (!markets || markets.length === 0) return [...NHL_DEFAULT_MARKETS];
  const valid = markets.filter((m) => PROP_TYPES.NHL.includes(m));
  return valid.length > 0 ? valid : [...NHL_DEFAULT_MARKETS];
}

async function storedNhlSlateFetch(date: string, eventIds?: string[]): Promise<PreviousFetch | null> {
  const day = Date.parse(`${date}T00:00:00Z`);
  const quotes = await prisma.oddsQuote.findMany({
    where: {
      fetchKind: "slate",
      sportKey: "icehockey_nhl",
      ...(eventIds && eventIds.length > 0 ? { eventId: { in: eventIds } } : {}),
      commenceTime: { gte: new Date(day - 86_400_000), lte: new Date(day + 2 * 86_400_000) },
    },
    select: { eventId: true, commenceTime: true, fetchedAt: true },
  });
  return previousSlateFetch(quotes, date, toNhlSlateDate);
}

/**
 * Fetch NHL Shots on Goal props (1 credit per game, 10-bookmaker list incl.
 * PrizePicks & Underdog) with full credit-floor and refetch protection.
 */
export async function ingestNhlSlate(
  date: string,
  opts?: NhlFetchOptions,
): Promise<NhlIngestSummary> {
  const slate = await getNhlSlate(date);
  const base: NhlIngestSummary = {
    ok: true,
    date,
    skipped: false,
    gamesOnSlate: slate.length,
    propsImported: 0,
    creditsRemaining: (await getOddsCredits())?.remaining ?? null,
  };

  if (!hasKey("ODDS_API_KEY")) {
    return { ...base, skipped: true, reason: "No ODDS_API_KEY set in .env" };
  }
  if (slate.length === 0) {
    return { ...base, skipped: true, reason: `No NHL games on ${date}` };
  }

  const locked = !(await tryAcquireLock(NHL_SLATE_LOCK_KEY, `nhl slate ${date}`, NHL_SLATE_LOCK_TTL_MS));
  if (locked) {
    return { ...base, ok: false, skipped: true, reason: "Another NHL fetch is already running" };
  }

  try {
    const settings = await getSettings();
    const markets = sanitizeNhlMarkets(opts?.markets);
    const maxGames = Math.max(1, Math.min(12, Math.round(opts?.maxGames ?? NHL_DEFAULT_MAX_GAMES)));
    const floor = settings.oddsCreditFloor;

    const listed = await listEvents(process.env.ODDS_API_KEY!, "NHL"); // 0 credits
    await recordOddsCredits(listed.status.remaining, listed.status.used);
    const remaining = listed.status.remaining ?? base.creditsRemaining;

    const selectedSet = opts?.selectedGameIds?.length ? new Set(opts.selectedGameIds) : null;
    const targetGames = selectedSet ? slate.filter((g) => selectedSet.has(g.eventId)) : slate;

    const pricedAll = notStartedYet(
      filterEventsForSlate(
        listed.events.map((e) => ({ ...e, commence_time: e.commenceTime })),
        date,
        toNhlSlateDate,
      ),
    );
    const priced = selectedSet
      ? pricedAll.filter((e) => findNhlGame(targetGames, e.homeTeam, e.awayTeam) != null)
      : pricedAll;

    if (priced.length === 0) {
      return {
        ...base,
        skipped: true,
        creditsRemaining: remaining,
        reason: "No upcoming NHL games priced on The Odds API yet",
      };
    }

    const gamesToFetch = Math.min(priced.length, maxGames);
    const credits = estimateCredits(gamesToFetch, markets.length);
    if (remaining != null && remaining - credits < floor) {
      return {
        ...base,
        skipped: true,
        creditsRemaining: remaining,
        reason: `Need ${credits} credits but floor is ${floor} (${remaining} remaining)`,
      };
    }

    const ledgerRows = await prisma.creditSpend.findMany({
      where: {
        kind: "slate",
        at: { gte: new Date(Date.now() - 36 * 60 * 60_000) },
      },
      select: { endpoint: true, status: true, at: true },
    });
    const pricedIds = priced.map((e) => e.id);
    const previous = mergePreviousFetch(
      await storedNhlSlateFetch(date, selectedSet ? pricedIds : undefined),
      ledgerSlateFetch(ledgerRows, pricedIds),
    );
    const block = refetchBlock(previous, Boolean(opts?.allowRefetch));
    if (block) {
      return {
        ...base,
        skipped: true,
        creditsRemaining: remaining,
        refetchBlocked: true,
        reason: block,
      };
    }

    const r = await withCreditKind("slate", () =>
      ingestOddsPropsForSport("NHL", {
        maxEvents: gamesToFetch,
        slateDate: date,
        toSlate: toNhlSlateDate,
        propTypes: markets,
        gameIdResolver: (home, away) => findNhlGame(slate, home, away)?.eventId ?? null,
        eventFilter: selectedSet
          ? (ev) => findNhlGame(targetGames, ev.home_team, ev.away_team) != null
          : undefined,
      }),
    );

    return {
      ...base,
      propsImported: r.imported,
      creditsRemaining: r.creditsRemaining ?? remaining,
      error: r.error,
    };
  } finally {
    await releaseLock(NHL_SLATE_LOCK_KEY);
  }
}
