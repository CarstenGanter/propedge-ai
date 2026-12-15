import "server-only";
import { prisma } from "@/lib/db/client";
import { getSettings } from "@/lib/settings";
import { ingestOddsPropsForSport } from "@/lib/oddsIngest";
import { oddsApiSupportsSport } from "@/lib/providers/live/theOddsApi";
import { generatePicksForDate } from "@/lib/generate";
import { generateTeamPicksForDate } from "@/lib/generateTeams";
import { createSettler } from "@/lib/autoSettlePick";
import { settleTeamPickById } from "@/lib/settleTeams";
import { getGameResult } from "@/lib/providers/live/espnTeams";
import { isLeague, type League } from "@/lib/teamLeagues";
import { hasKey } from "@/lib/providers/config";
import { getOddsCredits } from "@/lib/providerCache";
import { withCreditKind } from "@/lib/creditLedger";
import { todaySlate } from "@/lib/utils/dates";
import { ingestNflSlate } from "@/lib/nfl/ingest";
import { todayNflSlate } from "@/lib/nfl/slate";
import { ingestNbaSlate } from "@/lib/nba/ingest";
import { todayNbaSlate } from "@/lib/nba/slate";
import type { Sport, TeamSide } from "@/types";

export interface DailyRefreshSummary {
  ok: boolean;
  ranAt: string;
  sports: { sport: string; imported: number; events: number; error?: string }[];
  generated: { date: string; created: number; evaluated: number }[];
  settled: number;
  teamsGenerated: number;
  teamsSettled: number;
  creditsRemaining: number | null;
  /** NFL is game-day aware: on non-game days nothing is fetched (0 credits). */
  nfl?: { date: string; skipped: boolean; reason?: string; propsImported: number; picksCreated: number; creditsEstimate: number | null };
  error?: string;
}

/**
 * Fetch fresh props for every enabled, Odds-API-supported sport, then generate
 * ranked picks for each affected slate. Credit-aware: stops fetching if the
 * remaining balance drops below `creditFloor`. Safe to run headless from cron.
 */
export async function runDailyRefresh(opts?: {
  sports?: Sport[];
  maxEventsPerSport?: number;
  creditFloor?: number;
}): Promise<DailyRefreshSummary> {
  const ranAt = new Date().toISOString();
  const settings = await getSettings();

  if (!hasKey("ODDS_API_KEY")) {
    return { ok: false, ranAt, sports: [], generated: [], settled: 0, teamsGenerated: 0, teamsSettled: 0, creditsRemaining: null, error: "No ODDS_API_KEY set in .env" };
  }

  const enabled = (opts?.sports ?? (settings.sportsEnabled as Sport[])).filter((s) =>
    oddsApiSupportsSport(s),
  );
  const maxEvents = opts?.maxEventsPerSport ?? 8;
  const creditFloor = opts?.creditFloor ?? settings.oddsCreditFloor;

  const sportsOut: DailyRefreshSummary["sports"] = [];
  const today = todaySlate();
  const dates = new Set<string>([today]);
  // Seed from last known balance so the very first sport respects creditFloor.
  let creditsRemaining: number | null = (await getOddsCredits())?.remaining ?? null;
  let nfl: DailyRefreshSummary["nfl"];

  for (const sport of enabled) {
    if (creditsRemaining != null && creditsRemaining <= creditFloor) {
      sportsOut.push({ sport, imported: 0, events: 0, error: `Skipped — low credits (${creditsRemaining} ≤ floor ${creditFloor})` });
      continue;
    }
    if (sport === "NFL") {
      // Game-day aware: only this slate's games, only the configured markets,
      // and nothing at all on days without NFL games.
      const nflDate = todayNflSlate();
      const s = await ingestNflSlate(nflDate, { onlyIfGameday: true });
      if (s.creditsRemaining != null) creditsRemaining = s.creditsRemaining;
      nfl = {
        date: nflDate,
        skipped: s.skipped,
        reason: s.reason ?? s.error,
        propsImported: s.propsImported,
        picksCreated: s.picks?.created ?? 0,
        creditsEstimate: s.estimate?.credits ?? null,
      };
      sportsOut.push({
        sport,
        imported: s.propsImported,
        events: s.estimate?.gamesToFetch ?? 0,
        error: s.skipped ? s.reason : s.error ?? s.reason,
      });
      continue; // picks for the NFL slate were generated inside ingestNflSlate
    }
    if (sport === "NBA") {
      // Route NBA through the credit-safe slate ingester (3 default markets, game cap, refetch guard).
      const nbaDate = todayNbaSlate();
      const s = await ingestNbaSlate(nbaDate);
      if (s.creditsRemaining != null) creditsRemaining = s.creditsRemaining;
      sportsOut.push({
        sport,
        imported: s.propsImported,
        events: s.estimate?.gamesToFetch ?? 0,
        error: s.skipped ? s.reason : s.error ?? s.reason,
      });
      continue;
    }
    const r = await withCreditKind("daily", () => ingestOddsPropsForSport(sport, { maxEvents }));
    if (r.creditsRemaining != null) creditsRemaining = r.creditsRemaining;
    sportsOut.push({ sport, imported: r.imported, events: r.events, error: r.error });
    for (const d of r.dates) dates.add(d);
  }

  const generated: DailyRefreshSummary["generated"] = [];
  for (const date of dates) {
    const summary = await generatePicksForDate(date);
    if (summary.created > 0 || summary.evaluated > 0) {
      generated.push({ date, created: summary.created, evaluated: summary.evaluated });
    }
  }

  // Settle any still-pending picks from prior days (those games are now final).
  const settled = await settlePriorPending(today, settings);

  // Team picks: generate today's board only when credits remain above the floor.
  const teamGen =
    creditsRemaining != null && creditsRemaining <= creditFloor
      ? { created: 0, creditsRemaining }
      : await generateTeamPicksForDate(today);
  const teamsSettled = await settlePriorTeams(today);

  return {
    ok: true,
    ranAt,
    sports: sportsOut,
    generated,
    settled,
    teamsGenerated: teamGen.created,
    teamsSettled,
    // Fall back to the last recorded balance so a zero-cost run still reports it.
    creditsRemaining: teamGen.creditsRemaining ?? creditsRemaining ?? (await getOddsCredits())?.remaining ?? null,
    nfl,
  };
}

async function settlePriorTeams(today: string): Promise<number> {
  const picks = await prisma.teamPick.findMany({
    where: { status: "pending", isDemo: false, date: { lt: today } },
  });
  let settled = 0;
  for (const pick of picks) {
    if (!isLeague(pick.league)) continue;
    const result = await getGameResult(
      pick.league as League,
      pick.date.replace(/-/g, ""),
      pick.homeTeam,
      pick.awayTeam,
    );
    if (result.resolved && result.winner) {
      await settleTeamPickById(pick.id, { winner: result.winner as TeamSide });
      settled++;
    }
  }
  return settled;
}

async function settlePriorPending(
  today: string,
  settings: Awaited<ReturnType<typeof getSettings>>,
): Promise<number> {
  const picks = await prisma.pick.findMany({
    where: { status: "pending", isDemo: false, date: { lt: today } },
    include: { playerProp: true },
  });
  let settled = 0;
  // The same per-pick path as the auto-settle pass and the Results page.
  const settler = createSettler(settings);
  for (const pick of picks) {
    if ((await settler.settle(pick)).kind === "settled") settled++;
  }
  return settled;
}
