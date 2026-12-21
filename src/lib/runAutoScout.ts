import "server-only";
import { prisma } from "@/lib/db/client";
import { cacheGet, cacheSet, releaseLock, tryAcquireLock } from "@/lib/providerCache";
import { getNflSlate } from "@/lib/nfl/schedule";
import { ingestNflSlate } from "@/lib/nfl/ingest";
import { todayNflSlate } from "@/lib/nfl/slate";
import { getNbaSlate } from "@/lib/nba/schedule";
import { ingestNbaSlate } from "@/lib/nba/ingest";
import { todayNbaSlate } from "@/lib/nba/slate";
import { getNbaLineupShocks } from "@/lib/nba/lineupShockData";
import { getTodayCrossSportFlexPool } from "@/lib/prizePicksToday";
import { getBankrollRecords } from "@/lib/queries";
import { canonicalLedger } from "@/lib/ledger";
import { getSettings } from "@/lib/settings";
import { summarizeBankroll } from "@/lib/analytics";
import { sendAlert, type AlertDeliveryReport } from "@/lib/alerts/notify";
import {
  decideSportWaveFetch,
  evaluateAutoScoutSlip,
  formatAutoScoutAlert,
  formatAutoScoutPassSummary,
  type AutoScoutRecommendation,
  type ScoutWaveDecision,
  type UpcomingGameWindow,
} from "./autoScoutPlan";

const LOCK_KEY = "lock:auto-scout";
const LOCK_TTL_MS = 10 * 60_000;
const WAVES_KEY = (date: string) => `autoscout:waves:${date}`;
const ALERTED_KEY = (date: string) => `autoscout:alerted:${date}`;

export interface AutoScoutRunSummary {
  ok: boolean;
  source: string;
  dryRun: boolean;
  nflWave: ScoutWaveDecision;
  nbaWave: ScoutWaveDecision;
  fetchedSports: string[];
  fetchNotes: string[];
  recommendation: AutoScoutRecommendation | null;
  alertSent: boolean;
  alertSkippedReason?: string;
  delivery?: AlertDeliveryReport;
  line: string;
}

function configuredMaxStake(): number {
  const raw = Number(process.env.ALERT_MAX_STAKE ?? "5");
  return Number.isFinite(raw) && raw >= 1 ? Math.min(50, raw) : 5;
}

/**
 * Automated schedule-aware pick'em scout:
 *  1. Checks free ESPN NFL & NBA schedules (0 credits).
 *  2. ~25–65 min before a kickoff/tipoff wave, automatically fetches that slate
 *     once (respecting credit floor & refetch guards).
 *  3. Evaluates the Cross-Sport 5-Flex / 6-Flex pool with correlation filtering
 *     and Quarter-Kelly sizing capped at ALERT_MAX_STAKE ($5 default).
 *  4. Passes silently if no slip clears +3% EV; otherwise sends a tap-ready
 *     alert to Pixel (ntfy), Email (if configured), and macOS.
 */
export async function runAutoScout(
  source = "manual",
  opts?: { dryRun?: boolean; now?: Date },
): Promise<AutoScoutRunSummary> {
  const now = opts?.now ?? new Date();
  const nowMs = now.getTime();
  const dryRun = Boolean(opts?.dryRun);
  const nflDate = todayNflSlate(now);
  const nbaDate = todayNbaSlate(now);

  // Skip cleanly if explicitly disabled.
  if (process.env.AUTO_SCOUT_ENABLED === "false" && !dryRun) {
    const emptyWave = (sport: "NFL" | "NBA"): ScoutWaveDecision => ({
      sport,
      waveKey: `${sport}:disabled`,
      shouldFetch: false,
      reason: "AUTO_SCOUT_ENABLED=false",
      gamesInWave: 0,
      minutesToFirstGame: null,
    });
    return {
      ok: true,
      source,
      dryRun,
      nflWave: emptyWave("NFL"),
      nbaWave: emptyWave("NBA"),
      fetchedSports: [],
      fetchNotes: ["disabled"],
      recommendation: null,
      alertSent: false,
      alertSkippedReason: "disabled",
      line: "[auto-scout] disabled via AUTO_SCOUT_ENABLED=false",
    };
  }

  if (!dryRun) {
    const gotLock = await tryAcquireLock(LOCK_KEY, `auto-scout:${source}`, LOCK_TTL_MS);
    if (!gotLock) {
      const busyWave = (sport: "NFL" | "NBA"): ScoutWaveDecision => ({
        sport,
        waveKey: `${sport}:busy`,
        shouldFetch: false,
        reason: "another auto-scout run is active",
        gamesInWave: 0,
        minutesToFirstGame: null,
      });
      return {
        ok: true,
        source,
        dryRun,
        nflWave: busyWave("NFL"),
        nbaWave: busyWave("NBA"),
        fetchedSports: [],
        fetchNotes: [],
        recommendation: null,
        alertSent: false,
        alertSkippedReason: "locked",
        line: "[auto-scout] skipped (already running)",
      };
    }
  }

  try {
    const [nflGames, nbaGames, storedWaves, fetchedNbaRows] = await Promise.all([
      getNflSlate(nflDate).catch(() => []),
      getNbaSlate(nbaDate).catch(() => []),
      cacheGet<string[]>(WAVES_KEY(nbaDate), 36 * 60 * 60_000).catch(() => null),
      prisma.playerProp.findMany({
        where: { date: nbaDate, sport: "NBA", isDemo: false, gameId: { not: null } },
        select: { gameId: true },
        distinct: ["gameId"],
      }),
    ]);

    const fetchedWaveKeys = new Set<string>(storedWaves?.value ?? []);
    const fetchedNbaGameIds = new Set<string>(
      fetchedNbaRows.map((r) => r.gameId).filter((id): id is string => Boolean(id)),
    );

    const nflWindows: UpcomingGameWindow[] = nflGames
      .filter((g) => !g.completed)
      .map((g): UpcomingGameWindow => ({
        sport: "NFL",
        eventId: g.eventId,
        label: `${g.away.abbr}@${g.home.abbr}`,
        commenceMs: Date.parse(g.kickoffISO),
      }))
      .filter((g) => Number.isFinite(g.commenceMs));

    // Only track NBA games that don't already have props imported today so an
    // early afternoon wave never blocks the evening wave's newly-posted games.
    const nbaWindows: UpcomingGameWindow[] = nbaGames
      .filter((g) => !g.completed && !fetchedNbaGameIds.has(g.eventId))
      .map((g): UpcomingGameWindow => ({
        sport: "NBA",
        eventId: g.eventId,
        label: `${g.away.abbr}@${g.home.abbr}`,
        commenceMs: Date.parse(g.tipoffISO),
      }))
      .filter((g) => Number.isFinite(g.commenceMs));

    const nflWave = decideSportWaveFetch({
      sport: "NFL",
      slateDate: nflDate,
      games: nflWindows,
      nowMs,
      fetchedWaveKeys,
    });
    const nbaWave = decideSportWaveFetch({
      sport: "NBA",
      slateDate: nbaDate,
      games: nbaWindows,
      nowMs,
      fetchedWaveKeys,
    });

    const fetchedSports: string[] = [];
    const fetchNotes: string[] = [];

    if (nflWave.shouldFetch) {
      if (dryRun) {
        fetchNotes.push(`NFL dry-run would fetch (${nflWave.reason})`);
      } else {
        const res = await ingestNflSlate(nflDate, {
          onlyIfGameday: true,
          includeTeamPicks: false,
        });
        if (res.ok && !res.skipped) {
          fetchedSports.push("NFL");
          fetchedWaveKeys.add(nflWave.waveKey);
          fetchNotes.push(`NFL fetched ${res.propsImported} props`);
        } else {
          fetchNotes.push(`NFL skipped: ${res.reason ?? res.error ?? "unknown"}`);
          // Mark wave seen if blocked by refetch guard so we don't retry every 15 min.
          if (res.estimate?.refetchBlocked) fetchedWaveKeys.add(nflWave.waveKey);
        }
      }
    }

    if (nbaWave.shouldFetch) {
      const unfetchedIds = nbaWindows.map((g) => g.eventId);
      if (dryRun) {
        fetchNotes.push(`NBA dry-run would fetch ${unfetchedIds.length} unfetched game(s) (${nbaWave.reason})`);
      } else {
        const res = await ingestNbaSlate(nbaDate, { selectedGameIds: unfetchedIds });
        if (res.ok && !res.skipped) {
          fetchedSports.push("NBA");
          fetchedWaveKeys.add(nbaWave.waveKey);
          fetchNotes.push(`NBA fetched ${res.propsImported} props across ${unfetchedIds.length} game(s)`);
        } else {
          fetchNotes.push(`NBA skipped: ${res.reason ?? res.error ?? "unknown"}`);
          if (res.estimate?.refetchBlocked) fetchedWaveKeys.add(nbaWave.waveKey);
        }
      }
    }

    if (!dryRun && fetchedWaveKeys.size > (storedWaves?.value.length ?? 0)) {
      await cacheSet(WAVES_KEY(nbaDate), [...fetchedWaveKeys]);
    }

    // Evaluate current cross-sport Flex pool (0 credits — reads local DB).
    const [pool, settings, bankrollRows, shocks] = await Promise.all([
      getTodayCrossSportFlexPool(now),
      getSettings(),
      getBankrollRecords(),
      getNbaLineupShocks({ date: nbaDate, games: nbaGames, now }).catch(() => []),
    ]);

    const realBankroll = summarizeBankroll(
      canonicalLedger(bankrollRows, "All").entries,
      settings.bankrollStartingAmount,
    ).currentBankroll;

    const maxStake = configuredMaxStake();
    const rec = evaluateAutoScoutSlip({
      candidates: pool.selection.candidates,
      bankroll: realBankroll,
      maxStake,
    });

    if (rec.action === "PASS") {
      // Send a quiet low-priority summary ONLY right after a real scheduled wave
      // fetch (so the user knows Auto-Scout ran without spamming every 15 min).
      let passDelivery: AlertDeliveryReport | undefined;
      let passAlertSent = false;
      if (!dryRun && fetchedSports.length > 0) {
        const passMsg = formatAutoScoutPassSummary({
          fetchedSports,
          fetchNotes,
          rec,
          totalScannedProps: pool.totalScannedProps,
        });
        passDelivery = await sendAlert({
          title: passMsg.title,
          body: passMsg.body,
          priority: 2,
          tags: ["white_check_mark"],
        });
        passAlertSent = passDelivery.sentAny;
      }

      return {
        ok: true,
        source,
        dryRun,
        nflWave,
        nbaWave,
        fetchedSports,
        fetchNotes,
        recommendation: rec,
        alertSent: passAlertSent,
        alertSkippedReason: passAlertSent ? undefined : rec.reason,
        delivery: passDelivery,
        line: `[auto-scout] PASS — ${rec.reason}${passAlertSent ? " (quiet pass summary sent)" : ""} | NFL: ${nflWave.reason} | NBA: ${nbaWave.reason}`,
      };
    }

    // Deduplicate alerts so we don't ping the same slip every 15 minutes.
    const alertedHit = await cacheGet<string[]>(ALERTED_KEY(nbaDate), 36 * 60 * 60_000);
    const alerted = alertedHit?.value ?? [];
    if (alerted.includes(rec.fingerprint)) {
      return {
        ok: true,
        source,
        dryRun,
        nflWave,
        nbaWave,
        fetchedSports,
        fetchNotes,
        recommendation: rec,
        alertSent: false,
        alertSkippedReason: "slip already alerted today",
        line: `[auto-scout] PLAY already alerted (${rec.reason})`,
      };
    }

    const shockNotes = shocks
      .filter((s) => s.urgency === "hot" || s.urgency === "star_out")
      .slice(0, 3)
      .map(
        (s) =>
          `${s.headline} — check ${s.beneficiaries.slice(0, 2).map((b) => b.playerName).join(", ") || `${s.awayAbbr}@${s.homeAbbr}`}`,
      );

    const formatted = formatAutoScoutAlert({
      rec,
      shockNotes,
      appUrl: process.env.PROPEDGE_APP_URL?.trim() || "http://localhost:3000/parlays",
    });

    if (dryRun) {
      return {
        ok: true,
        source,
        dryRun,
        nflWave,
        nbaWave,
        fetchedSports,
        fetchNotes,
        recommendation: rec,
        alertSent: false,
        alertSkippedReason: "dry-run",
        line: `[auto-scout] DRY-RUN PLAY: ${formatted.title}`,
      };
    }

    const delivery = await sendAlert({
      title: formatted.title,
      body: formatted.body,
      priority: 4,
      tags: ["moneybag", "chart_with_upwards_trend"],
      clickUrl: process.env.PROPEDGE_APP_URL?.trim() || "http://localhost:3000/parlays",
    });

    if (delivery.sentAny) {
      await cacheSet(ALERTED_KEY(nbaDate), [...alerted, rec.fingerprint]);
    }

    const channelSummary = delivery.results.map((r) => `${r.channel}:${r.ok ? "ok" : r.detail}`).join(", ");
    return {
      ok: true,
      source,
      dryRun,
      nflWave,
      nbaWave,
      fetchedSports,
      fetchNotes,
      recommendation: rec,
      alertSent: delivery.sentAny,
      delivery,
      line: `[auto-scout] ALERTED (${rec.reason}) via [${channelSummary || "no channels configured"}]`,
    };
  } finally {
    if (!dryRun) {
      await releaseLock(LOCK_KEY).catch(() => {});
    }
  }
}
