import "server-only";
import { getSettings } from "@/lib/settings";
import { hasKey } from "@/lib/providers/config";
import { estimateCredits, fetchPlayerProps, filterEventsForSlate, listEvents, notStartedYet } from "@/lib/providers/live/theOddsApi";
import { saveQuotes } from "@/lib/oddsStore";
import { getOddsCredits, recordOddsCredits, releaseLock, tryAcquireLock } from "@/lib/providerCache";

import { withCreditKind } from "@/lib/creditLedger";
import { ingestOddsPropsForSport } from "@/lib/oddsIngest";
import { generatePicksForDate, type GenerationSummary } from "@/lib/generate";
import { generateTeamPicksForDate, type TeamGenerationSummary } from "@/lib/generateTeams";
import { findNflGame, getNflSlate, type NflGame } from "./schedule";
import { warmNflGameContexts } from "./gameContext";
import { getDefenseAgg, refreshNflDefense, type DefenseRefreshSummary } from "./defenseCache";
import { nflSeasonForDate, toNflSlateDate } from "./slate";
import { ledgerSlateFetch, mergePreviousFetch, previousSlateFetch, refetchBlock, type PreviousFetch } from "./fetchGuard";
import { prisma } from "@/lib/db/client";
import { ladderPropTypesFor, RUSH_LADDERS } from "./ladderPlan";
import { planFor, spendVsPlan } from "@/lib/creditPlan";

/** Held while a slate fetch is buying props; the same expiry as the other paid and scheduled jobs' locks. */
const SLATE_LOCK_KEY = "lock:nfl:slate-fetch";
const SLATE_LOCK_TTL_MS = 10 * 60_000;

/**
 * NFL game-day orchestration. Everything except the Odds API pull is free:
 * ESPN slate → (credit estimate + floor check) → Odds API props for that
 * slate's games only → game contexts (injury reports, odds, weather) → defense
 * aggregates (new box scores only) → ranked picks.
 */

/**
 * Alternate-line ladders bought with a slate fetch, for fitting the consensus
 * spread, ~1 credit per game each. Receiving yards ran 2026-10-20 → 10-25 and
 * stopped once the σ price test passed; rushing yards run on the Sundays
 * ladderPlan.ts names (November budget, 2026-10-26). Any other slate: none.
 */
async function laddersForSlate(date: string): Promise<{ propTypes: string[]; note?: string }> {
  if (date !== RUSH_LADDERS.second) return ladderPropTypesFor(date, null);
  const plan = planFor(RUSH_LADDERS.checkThrough)!;
  const spends = await prisma.creditSpend.findMany({
    where: { at: { gte: plan.periodStart, lt: plan.periodEnd } },
    select: { at: true, credits: true },
  });
  return ladderPropTypesFor(date, spendVsPlan(plan, spends, RUSH_LADDERS.checkThrough).drift);
}

export interface NflFetchEstimate {
  date: string;
  gamesOnSlate: number; // per ESPN
  gamesPriced: number; // per The Odds API events list (what would be charged)
  gamesToFetch: number; // after the max-games cap
  markets: string[];
  /** Alternate ladders bought alongside, and their share of `credits`. */
  altMarkets: string[];
  altCredits: number;
  /** Why scheduled ladders were dropped (the Nov 15 spend rule), if they were. */
  altNote?: string;
  credits: number;
  creditsKnownRemaining: number | null;
  creditsAfter: number | null;
  floor: number;
  allowed: boolean;
  reason?: string;
  /** The slate fetch already made for this date, if any (ISO time). */
  previousFetch: { at: string; games: number } | null;
  /** Refused only because it would repeat that fetch; allowRefetch lets it run. */
  refetchBlocked: boolean;
}

/** The slate fetch already stored for a date (free: reads the odds store). */
async function storedSlateFetch(date: string): Promise<PreviousFetch | null> {
  const day = Date.parse(`${date}T00:00:00Z`);
  const quotes = await prisma.oddsQuote.findMany({
    where: {
      fetchKind: "slate",
      sportKey: "americanfootball_nfl",
      commenceTime: { gte: new Date(day - 86_400_000), lte: new Date(day + 2 * 86_400_000) },
    },
    select: { eventId: true, commenceTime: true, fetchedAt: true },
  });
  return previousSlateFetch(quotes, date, toNflSlateDate);
}

export async function estimateNflFetch(date: string, opts?: { allowRefetch?: boolean }): Promise<NflFetchEstimate> {
  const settings = await getSettings();
  const markets = settings.nflMarkets;
  const floor = settings.oddsCreditFloor;
  const slate = await getNflSlate(date);
  const base: NflFetchEstimate = {
    date,
    gamesOnSlate: slate.length,
    gamesPriced: 0,
    gamesToFetch: 0,
    markets,
    altMarkets: [],
    altCredits: 0,
    credits: 0,
    creditsKnownRemaining: (await getOddsCredits())?.remaining ?? null,
    creditsAfter: null,
    floor,
    allowed: false,
    previousFetch: null,
    refetchBlocked: false,
  };
  if (!hasKey("ODDS_API_KEY")) return { ...base, reason: "No ODDS_API_KEY set in .env" };
  if (slate.length === 0) return { ...base, reason: `No NFL games on ${date}` };
  if (markets.length === 0) return { ...base, reason: "No NFL markets enabled in Settings" };

  const listed = await listEvents(process.env.ODDS_API_KEY!, "NFL"); // free
  await recordOddsCredits(listed.status.remaining, listed.status.used);
  const remaining = listed.status.remaining ?? base.creditsKnownRemaining;
  // Only games still to kick off — the fetch skips the rest, so the estimate must too.
  const priced = notStartedYet(
    filterEventsForSlate(
      listed.events.map((e) => ({ ...e, commence_time: e.commenceTime })),
      date,
      toNflSlateDate,
    ),
  );
  const gamesToFetch = Math.min(priced.length, settings.nflMaxGames);
  const ladders = await laddersForSlate(date);
  const altCredits = estimateCredits(gamesToFetch, ladders.propTypes.length);
  const credits = estimateCredits(gamesToFetch, markets.length) + altCredits;
  const creditsAfter = remaining != null ? remaining - credits : null;
  const est: NflFetchEstimate = {
    ...base,
    gamesPriced: priced.length,
    gamesToFetch,
    altMarkets: ladders.propTypes,
    altCredits,
    altNote: ladders.note,
    credits,
    creditsKnownRemaining: remaining,
    creditsAfter,
    allowed: gamesToFetch > 0 && (creditsAfter == null || creditsAfter >= floor),
  };
  if (!listed.status.ok) est.reason = listed.status.error ?? "The Odds API request failed";
  else if (priced.length === 0) est.reason = "The Odds API lists no upcoming games for this date (already started, or not posted yet)";
  else if (!est.allowed) est.reason = `Would leave ${creditsAfter} credits, below your floor of ${floor}`;

  // Stored quotes, or failing those the credit ledger: a game paid for but
  // never stored (a crash mid-fetch) still counts as bought.
  const ledgerRows = await prisma.creditSpend.findMany({
    where: { kind: "slate", status: 200, at: { gte: new Date(Date.parse(`${date}T00:00:00Z`) - 3 * 86_400_000) } },
    select: { endpoint: true, status: true, at: true },
  });
  const previous = mergePreviousFetch(await storedSlateFetch(date), ledgerSlateFetch(ledgerRows, priced.map((e) => e.id)));
  est.previousFetch = previous ? { at: previous.at.toISOString(), games: previous.games } : null;
  const block = refetchBlock(previous, Boolean(opts?.allowRefetch));
  if (block && est.allowed) {
    est.allowed = false;
    est.refetchBlocked = true;
    est.reason = block;
  }
  return est;
}

export interface NflPrepareSummary {
  contextsWarmed: number;
  defense: { season: DefenseRefreshSummary | null; prior: DefenseRefreshSummary | null };
  nflverse: { season: number; idMapPlayers: number; weeklyRows: number; snapRows: number; latestWeek: number | null } | null;
}

/**
 * Free research prep for a slate: game contexts (injury report / odds /
 * weather) and defense aggregates. Backfills the prior season once.
 */
export async function prepareNflResearch(date: string, slate?: NflGame[]): Promise<NflPrepareSummary> {
  const games = slate ?? (await getNflSlate(date));
  const contextsWarmed = games.length ? await warmNflGameContexts(games) : 0;
  const { season, prior } = nflSeasonForDate(date);
  // Snap share / target share for the whole league, free and keyless.
  const { refreshNflverse } = await import("@/lib/providers/live/nflverse");
  const nflverse = await refreshNflverse(season).catch(() => null);
  const seasonSummary = await refreshNflDefense(season).catch(() => null);
  let priorSummary: DefenseRefreshSummary | null = null;
  if (!(await getDefenseAgg(prior))) {
    priorSummary = await refreshNflDefense(prior).catch(() => null);
  }
  return { contextsWarmed, defense: { season: seasonSummary, prior: priorSummary }, nflverse };
}

export interface NflIngestSummary {
  ok: boolean;
  date: string;
  skipped: boolean;
  reason?: string;
  gamesOnSlate: number;
  estimate: NflFetchEstimate | null;
  propsImported: number;
  creditsRemaining: number | null;
  prepare: NflPrepareSummary | null;
  picks: GenerationSummary | null;
  teamPicks: TeamGenerationSummary | null;
  /** See OddsIngestResult.underdogPricesReal. */
  underdogPricesReal?: boolean | null;
  /** Alternate-ladder quotes stored for the σ fit. */
  altQuotes?: number;
  error?: string;
}

export async function ingestNflSlate(
  date: string,
  opts?: { onlyIfGameday?: boolean; includeTeamPicks?: boolean; skipOddsFetch?: boolean; allowRefetch?: boolean },
): Promise<NflIngestSummary> {
  const slate = await getNflSlate(date);
  const summary: NflIngestSummary = {
    ok: true,
    date,
    skipped: false,
    gamesOnSlate: slate.length,
    estimate: null,
    propsImported: 0,
    creditsRemaining: null,
    prepare: null,
    picks: null,
    teamPicks: null,
  };
  if (slate.length === 0 && opts?.onlyIfGameday) {
    return { ...summary, skipped: true, reason: `No NFL games on ${date} — nothing fetched (0 credits).` };
  }

  // One slate fetch at a time, across the app and the background jobs: two at
  // once would both pass the repeat guard and both pay. Same lock and expiry as
  // the closing-capture, news and settle jobs.
  const locked = !opts?.skipOddsFetch && !(await tryAcquireLock(SLATE_LOCK_KEY, `slate ${date}`, SLATE_LOCK_TTL_MS));
  if (locked) summary.reason = "Another props fetch is running right now — not buying the same games twice. Try again in a minute.";
  if (!opts?.skipOddsFetch && !locked) {
    try {
      const estimate = await estimateNflFetch(date, { allowRefetch: opts?.allowRefetch });
      summary.estimate = estimate;
      summary.creditsRemaining = estimate.creditsKnownRemaining;
      if (estimate.allowed) {
        const settings = await getSettings();
        const r = await withCreditKind("slate", () =>
          ingestOddsPropsForSport("NFL", {
            maxEvents: settings.nflMaxGames,
            slateDate: date,
            toSlate: toNflSlateDate,
            propTypes: settings.nflMarkets,
            gameIdResolver: (home, away) => findNflGame(slate, home, away)?.eventId ?? null,
          }),
        );
        summary.propsImported = r.imported;
        summary.creditsRemaining = r.creditsRemaining ?? summary.creditsRemaining;
        summary.underdogPricesReal = r.underdogPricesReal;
        if (r.error) summary.error = r.error; // a failed or partial fetch
        // Alternate ladders: quotes for the odds store only, priced into the estimate above.
        // Exactly the ladders the estimate priced, so the spend matches what was confirmed.
        if (r.ok && estimate.altMarkets.length > 0) {
          const alt = await withCreditKind("alt", () =>
            fetchPlayerProps(process.env.ODDS_API_KEY!, "NFL", {
              maxEvents: settings.nflMaxGames,
              slateDate: date,
              toSlate: toNflSlateDate,
              propTypes: estimate.altMarkets,
              alternates: true,
            }),
          );
          await recordOddsCredits(alt.status.remaining, alt.status.used);
          summary.altQuotes = await saveQuotes(alt.quotes, new Date(), "alt");
          if (alt.status.remaining != null) summary.creditsRemaining = alt.status.remaining;
        }
      } else {
        summary.reason = estimate.reason;
      }
    } finally {
      await releaseLock(SLATE_LOCK_KEY);
    }
  }

  summary.prepare = await prepareNflResearch(date, slate);
  summary.picks = await generatePicksForDate(date);
  if (opts?.includeTeamPicks) {
    summary.teamPicks = await generateTeamPicksForDate(date);
    if (summary.teamPicks.creditsRemaining != null) summary.creditsRemaining = summary.teamPicks.creditsRemaining;
  }
  return summary;
}
