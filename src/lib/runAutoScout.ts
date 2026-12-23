import "server-only";
import { prisma } from "@/lib/db/client";
import { cacheGet, cacheSet, releaseLock, tryAcquireLock } from "@/lib/providerCache";
import { getNflSlate } from "@/lib/nfl/schedule";
import { ingestNflSlate } from "@/lib/nfl/ingest";
import { todayNflSlate } from "@/lib/nfl/slate";
import { getNbaSlate } from "@/lib/nba/schedule";
import { ingestNbaSlate } from "@/lib/nba/ingest";
import { todayNbaSlate } from "@/lib/nba/slate";
import { getNhlSlate } from "@/lib/nhl/schedule";
import { ingestNhlSlate } from "@/lib/nhl/ingest";
import { todayNhlSlate } from "@/lib/nhl/slate";
import { getNbaLineupShocks } from "@/lib/nba/lineupShockData";
import { getTodayVenueFlexPool } from "@/lib/prizePicksToday";
import { getBankrollRecords } from "@/lib/queries";
import { canonicalLedger } from "@/lib/ledger";
import { getSettings } from "@/lib/settings";
import { summarizeBankroll } from "@/lib/analytics";
import { sendAlert, type AlertDeliveryReport } from "@/lib/alerts/notify";
import {
  alertBlockReason,
  decideSportWaveFetch,
  DEFAULT_MAX_ALERTS_PER_DAY,
  evaluateAutoScoutSlip,
  formatAutoScoutAlert,
  formatAutoScoutPassSummary,
  type AutoScoutRecommendation,
  type ScoutSport,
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
  nhlWave: ScoutWaveDecision;
  fetchedSports: string[];
  fetchNotes: string[];
  recommendation: AutoScoutRecommendation | null;
  underdogRecommendation: AutoScoutRecommendation | null;
  alertSent: boolean;
  alertSkippedReason?: string;
  delivery?: AlertDeliveryReport;
  line: string;
}

function configuredMaxStake(): number {
  const raw = Number(process.env.ALERT_MAX_STAKE ?? "5");
  return Number.isFinite(raw) && raw >= 1 ? Math.min(50, raw) : 5;
}

function configuredMaxAlertsPerDay(): number {
  const raw = Number(process.env.ALERT_MAX_PER_DAY || DEFAULT_MAX_ALERTS_PER_DAY);
  return Number.isInteger(raw) && raw >= 0 ? raw : DEFAULT_MAX_ALERTS_PER_DAY;
}

/**
 * Automated schedule-aware pick'em scout across NFL, NBA, and NHL:
 *  1. Checks free ESPN NFL, NBA & NHL schedules (0 credits).
 *  2. ~25–65 min before a wave starts, fetches ONLY unfetched games in that
 *     sport (NHL pulls Shots on Goal ONLY = 1 credit/game), respecting credit
 *     floor & refetch guards.
 *  3. Evaluates BOTH PrizePicks (5/6-Flex) and Underdog (5/6-Flex Insured,
 *     53.82% bar) with slip-level +3% EV and correlation filtering, capped at
 *     ALERT_MAX_STAKE ($5 default).
 *  4. Sends a tap-ready PLAY alert to Pixel when either venue clears +3% EV, at
 *     most ALERT_MAX_PER_DAY (2) a day and never one that mostly repeats a slip
 *     already sent (alertBlockReason), or one quiet low-priority PASS summary right after a wave fetch.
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
  const nhlDate = todayNhlSlate(now);

  const staticWave = (sport: ScoutSport, suffix: string, reason: string): ScoutWaveDecision => ({
    sport,
    waveKey: `${sport}:${suffix}`,
    shouldFetch: false,
    reason,
    gamesInWave: 0,
    minutesToFirstGame: null,
  });

  if (process.env.AUTO_SCOUT_ENABLED === "false" && !dryRun) {
    return {
      ok: true,
      source,
      dryRun,
      nflWave: staticWave("NFL", "disabled", "AUTO_SCOUT_ENABLED=false"),
      nbaWave: staticWave("NBA", "disabled", "AUTO_SCOUT_ENABLED=false"),
      nhlWave: staticWave("NHL", "disabled", "AUTO_SCOUT_ENABLED=false"),
      fetchedSports: [],
      fetchNotes: ["disabled"],
      recommendation: null,
      underdogRecommendation: null,
      alertSent: false,
      alertSkippedReason: "disabled",
      line: "[auto-scout] disabled via AUTO_SCOUT_ENABLED=false",
    };
  }

  if (!dryRun) {
    const gotLock = await tryAcquireLock(LOCK_KEY, `auto-scout:${source}`, LOCK_TTL_MS);
    if (!gotLock) {
      return {
        ok: true,
        source,
        dryRun,
        nflWave: staticWave("NFL", "busy", "another auto-scout run is active"),
        nbaWave: staticWave("NBA", "busy", "another auto-scout run is active"),
        nhlWave: staticWave("NHL", "busy", "another auto-scout run is active"),
        fetchedSports: [],
        fetchNotes: [],
        recommendation: null,
        underdogRecommendation: null,
        alertSent: false,
        alertSkippedReason: "locked",
        line: "[auto-scout] skipped (already running)",
      };
    }
  }

  try {
    const [nflGames, nbaGames, nhlGames, storedWaves, fetchedNbaRows, fetchedNhlRows] = await Promise.all([
      getNflSlate(nflDate).catch(() => []),
      getNbaSlate(nbaDate).catch(() => []),
      getNhlSlate(nhlDate).catch(() => []),
      cacheGet<string[]>(WAVES_KEY(nbaDate), 36 * 60 * 60_000).catch(() => null),
      prisma.playerProp.findMany({
        where: { date: nbaDate, sport: "NBA", isDemo: false, gameId: { not: null } },
        select: { gameId: true },
        distinct: ["gameId"],
      }),
      prisma.playerProp.findMany({
        where: { date: nhlDate, sport: "NHL", isDemo: false, gameId: { not: null } },
        select: { gameId: true },
        distinct: ["gameId"],
      }),
    ]);

    const fetchedWaveKeys = new Set<string>(storedWaves?.value ?? []);
    const fetchedNbaGameIds = new Set<string>(
      fetchedNbaRows.map((r) => r.gameId).filter((id): id is string => Boolean(id)),
    );
    const fetchedNhlGameIds = new Set<string>(
      fetchedNhlRows.map((r) => r.gameId).filter((id): id is string => Boolean(id)),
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

    const nbaWindows: UpcomingGameWindow[] = nbaGames
      .filter((g) => !g.completed && !fetchedNbaGameIds.has(g.eventId))
      .map((g): UpcomingGameWindow => ({
        sport: "NBA",
        eventId: g.eventId,
        label: `${g.away.abbr}@${g.home.abbr}`,
        commenceMs: Date.parse(g.tipoffISO),
      }))
      .filter((g) => Number.isFinite(g.commenceMs));

    const nhlWindows: UpcomingGameWindow[] = nhlGames
      .filter((g) => !g.completed && !fetchedNhlGameIds.has(g.eventId))
      .map((g): UpcomingGameWindow => ({
        sport: "NHL",
        eventId: g.eventId,
        label: `${g.away.abbr}@${g.home.abbr}`,
        commenceMs: Date.parse(g.puckDropISO),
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
    const nhlWave = decideSportWaveFetch({
      sport: "NHL",
      slateDate: nhlDate,
      games: nhlWindows,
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

    if (nhlWave.shouldFetch) {
      const unfetchedIds = nhlWindows.map((g) => g.eventId);
      if (dryRun) {
        fetchNotes.push(`NHL dry-run would fetch ${unfetchedIds.length} unfetched SOG game(s) (${nhlWave.reason})`);
      } else {
        const res = await ingestNhlSlate(nhlDate, { selectedGameIds: unfetchedIds });
        if (res.ok && !res.skipped && res.propsImported > 0) {
          fetchedSports.push("NHL");
          fetchedWaveKeys.add(nhlWave.waveKey);
          fetchNotes.push(`NHL SOG fetched ${res.propsImported} props`);
        } else {
          fetchNotes.push(`NHL skipped: ${res.reason ?? res.error ?? "no SOG props yet"}`);
          if (res.refetchBlocked) fetchedWaveKeys.add(nhlWave.waveKey);
        }
      }
    }

    if (!dryRun && fetchedWaveKeys.size > (storedWaves?.value.length ?? 0)) {
      await cacheSet(WAVES_KEY(nbaDate), [...fetchedWaveKeys]);
    }

    // Evaluate BOTH PrizePicks and Underdog cross-sport pools (0 credits — reads local DB).
    // minFlexValue: 1.0 keeps every strictly +EV leg above break-even so strong anchors
    // pair cleanly with solid positive filler legs under the strict +3% net slip EV gate.
    const [ppPool, udPool, settings, bankrollRows, shocks] = await Promise.all([
      getTodayVenueFlexPool("prizepicks", { now, minFlexValue: 1.0 }),
      getTodayVenueFlexPool("underdog", { now, minFlexValue: 1.0 }),
      getSettings(),
      getBankrollRecords(),
      getNbaLineupShocks({ date: nbaDate, games: nbaGames, now }).catch(() => []),
    ]);

    const realBankroll = summarizeBankroll(
      canonicalLedger(bankrollRows, "All").entries,
      settings.bankrollStartingAmount,
    ).currentBankroll;

    const maxStake = configuredMaxStake();
    const ppRec = evaluateAutoScoutSlip({
      venue: "prizepicks",
      candidates: ppPool.selection.candidates,
      bankroll: realBankroll,
      maxStake,
    });
    const udRec = evaluateAutoScoutSlip({
      venue: "underdog",
      candidates: udPool.selection.candidates,
      bankroll: realBankroll,
      maxStake,
    });

    // Best first: when both venues offer the same legs, only the better payout is sent.
    const playableRecs = [ppRec, udRec]
      .filter((r) => r.action === "PLAY")
      .sort((a, b) => b.selection.economics!.ev - a.selection.economics!.ev);

    if (playableRecs.length === 0) {
      let passDelivery: AlertDeliveryReport | undefined;
      let passAlertSent = false;
      if (!dryRun && fetchedSports.length > 0) {
        const passMsg = formatAutoScoutPassSummary({
          fetchedSports,
          fetchNotes,
          rec: ppRec,
          underdogRec: udRec,
          totalScannedProps: ppPool.totalScannedProps + udPool.totalScannedProps,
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
        nhlWave,
        fetchedSports,
        fetchNotes,
        recommendation: ppRec,
        underdogRecommendation: udRec,
        alertSent: passAlertSent,
        alertSkippedReason: passAlertSent ? undefined : `PP: ${ppRec.reason} | UD: ${udRec.reason}`,
        delivery: passDelivery,
        line: `[auto-scout] PASS — PP: ${ppRec.reason} | UD: ${udRec.reason}${passAlertSent ? " (quiet pass summary sent)" : ""} | NFL: ${nflWave.reason} | NBA: ${nbaWave.reason} | NHL: ${nhlWave.reason}`,
      };
    }

    const alertedHit = await cacheGet<string[]>(ALERTED_KEY(nbaDate), 36 * 60 * 60_000);
    const alerted = [...(alertedHit?.value ?? [])];
    const shockNotes = shocks
      .filter((s) => s.urgency === "hot" || s.urgency === "star_out")
      .slice(0, 3)
      .map(
        (s) =>
          `${s.headline} — check ${s.beneficiaries.slice(0, 2).map((b) => b.playerName).join(", ") || `${s.awayAbbr}@${s.homeAbbr}`}`,
      );

    let sentAny = false;
    let lastDelivery: AlertDeliveryReport | undefined;
    const sentLabels: string[] = [];

    const maxPerDay = configuredMaxAlertsPerDay();
    const blocked: string[] = [];
    for (const rec of playableRecs) {
      const block = alertBlockReason(rec.fingerprint, alerted, maxPerDay);
      if (block) {
        blocked.push(`${rec.reason}: ${block}`);
        continue;
      }
      const formatted = formatAutoScoutAlert({
        rec,
        shockNotes,
        appUrl: process.env.PROPEDGE_APP_URL?.trim() || "http://localhost:3000/parlays",
      });
      if (dryRun) {
        alerted.push(rec.fingerprint);
        sentLabels.push(`DRY-RUN ${formatted.title}`);
        continue;
      }
      const delivery = await sendAlert({
        title: formatted.title,
        body: formatted.body,
        priority: 4,
        tags: ["moneybag", "chart_with_upwards_trend"],
        clickUrl: process.env.PROPEDGE_APP_URL?.trim() || "http://localhost:3000/parlays",
      });
      lastDelivery = delivery;
      if (delivery.sentAny) {
        sentAny = true;
        alerted.push(rec.fingerprint);
        sentLabels.push(rec.reason);
      }
    }

    if (!dryRun && sentAny) {
      await cacheSet(ALERTED_KEY(nbaDate), alerted);
    }

    return {
      ok: true,
      source,
      dryRun,
      nflWave,
      nbaWave,
      nhlWave,
      fetchedSports,
      fetchNotes,
      recommendation: ppRec,
      underdogRecommendation: udRec,
      alertSent: sentAny,
      alertSkippedReason: sentAny ? undefined : dryRun ? "dry-run" : blocked.join(" | ") || "delivery failed",
      delivery: lastDelivery,
      line:
        sentLabels.length > 0
          ? `[auto-scout] ALERTED (${sentLabels.join(" | ")})`
          : `[auto-scout] PLAY not sent (${blocked.join(" | ") || "delivery failed"})`,
    };
  } finally {
    if (!dryRun) {
      await releaseLock(LOCK_KEY).catch(() => {});
    }
  }
}
