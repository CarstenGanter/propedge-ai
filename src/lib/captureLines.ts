import "server-only";
import { prisma } from "@/lib/db/client";
import { fetchMoneylines } from "@/lib/providers/live/theOddsApiTeams";
import { fetchPlayerProps, oddsApiSupportsSport, type FetchPropsResult, type NormalizedProp } from "@/lib/providers/live/theOddsApi";
import { fetchSportsGameOddsProps, sportsGameOddsSupportsSport } from "@/lib/providers/live/sportsGameOdds";
import { hasKey } from "@/lib/providers/config";
import { teamsMatch } from "@/lib/utils/teamName";
import { isLeague, type League } from "@/lib/teamLeagues";
import { todaySlate } from "@/lib/utils/dates";
import { toNflSlateDate } from "@/lib/nfl/slate";
import { pickByName } from "@/lib/utils/playerName";
import { sideProbsAtLine } from "@/lib/analysis/quoteHistory";
import { pricedAt } from "@/lib/analysis/marketConsensus";
import { consensusOf, parseSnapshot } from "@/lib/marketSnapshot";
import { saveQuotes } from "@/lib/oddsStore";
import { playedLine } from "@/lib/settlement";
import { getOddsCredits, recordOddsCredits } from "@/lib/providerCache";
import { getSettings } from "@/lib/settings";
import { withCreditKind } from "@/lib/creditLedger";
import { marketsForEvent } from "@/lib/closingPlan";
import type { Direction, Sport, TeamSide } from "@/types";
import type { Pick, PlayerProp } from "@prisma/client";

export interface CaptureSummary {
  ok: boolean;
  teamPicksUpdated: number;
  propPicksUpdated: number;
  creditsRemaining: number | null;
  /** Games a paid request returned odds for. A game missing here cost nothing. */
  pricedGames?: { home: string; away: string }[];
  error?: string;
}

/**
 * Record the current market line as the "closing" line for still-pending picks,
 * so we can compute Closing Line Value at settlement. Best run near game time.
 * Team lines are cheap (bulk h2h ~1 credit/league); prop lines are per-event and
 * credit-heavy, so they're capped and can be skipped.
 */
export async function captureClosingLines(opts?: {
  date?: string;
  includeProps?: boolean;
  maxEventsPerSport?: number;
  /** Also re-price moneyline team picks (default true). */
  includeTeamPicks?: boolean;
  /**
   * Skip picks that already have a closing line. The scheduled job runs many
   * times a day, and must never pay twice for the same game.
   */
  onlyUncaptured?: boolean;
  /** Only re-price events that pass this test — nothing is paid for the rest. */
  eventFilter?: (event: { commence_time: string; home_team: string; away_team: string }) => boolean;
  /** Restrict prop capture to these sports. */
  sports?: Sport[];
}): Promise<CaptureSummary> {
  const hasOddsKey = hasKey("ODDS_API_KEY");
  const hasSgoKey = hasKey("SPORTSGAMEODDS_API_KEY");
  if (!hasOddsKey && !hasSgoKey) {
    return {
      ok: false,
      teamPicksUpdated: 0,
      propPicksUpdated: 0,
      creditsRemaining: null,
      error: "No ODDS_API_KEY or SPORTSGAMEODDS_API_KEY set in .env",
    };
  }
  const [knownCredits, settings] = await Promise.all([getOddsCredits(), getSettings()]);
  const oddsBlocked = knownCredits != null && knownCredits.remaining <= settings.oddsCreditFloor;
  if (oddsBlocked && !hasSgoKey) {
    return {
      ok: false,
      teamPicksUpdated: 0,
      propPicksUpdated: 0,
      creditsRemaining: knownCredits.remaining,
      error: `Blocked — Odds API credits (${knownCredits.remaining}) are at or below your ${settings.oddsCreditFloor}-credit floor.`,
    };
  }
  const date = opts?.date ?? todaySlate();
  const apiKey = process.env.ODDS_API_KEY ?? "";
  let creditsRemaining: number | null = knownCredits?.remaining ?? null;

  // ---- Team picks (moneyline) — cheap bulk fetch per league ----
  const teamPicks =
    opts?.includeTeamPicks === false || !hasOddsKey || oddsBlocked
      ? []
      : await prisma.teamPick.findMany({
          where: { date, status: "pending", isDemo: false },
        });
  const leagues = [...new Set(teamPicks.map((p) => p.league))].filter(isLeague) as League[];
  let teamPicksUpdated = 0;

  for (const league of leagues) {
    const ml = await withCreditKind("closing-moneyline", () => fetchMoneylines(league, apiKey));
    if (ml.creditsRemaining != null) creditsRemaining = ml.creditsRemaining;
    await recordOddsCredits(ml.creditsRemaining, null);
    if (!ml.ok) continue;
    for (const pick of teamPicks.filter((p) => p.league === league)) {
      const game = ml.games.find(
        (g) => teamsMatch(g.homeTeam, pick.homeTeam) && teamsMatch(g.awayTeam, pick.awayTeam),
      );
      if (!game) continue; // game not upcoming (started/final) or unmatched — skip
      const side = pick.recommendedSide as TeamSide;
      const closingWinProb = side === "HOME" ? game.homeProb : side === "AWAY" ? game.awayProb : game.drawProb;
      const closingPrice = side === "HOME" ? game.homePrice : side === "AWAY" ? game.awayPrice : game.drawPrice;
      await prisma.teamPick.update({
        where: { id: pick.id },
        data: { closingWinProb, closingPrice: closingPrice ?? null, closingCapturedAt: new Date() },
      });
      teamPicksUpdated++;
    }
  }

  // ---- Player props — per-event, credit-heavy, capped & opt-in ----
  let propPicksUpdated = 0;
  const pricedGames: { home: string; away: string }[] = [];
  let fetchError: string | undefined;
  if (opts?.includeProps !== false) {
    const picks = await prisma.pick.findMany({
      where: {
        date,
        status: "pending",
        isDemo: false,
        ...(opts?.onlyUncaptured ? { closingProb: null } : {}),
      },
      include: { playerProp: true },
    });
    const marketPicks = picks.filter(
      (p) => p.playerProp.source === "The Odds API" || p.playerProp.source === "SportsGameOdds",
    );
    const sports = [...new Set(marketPicks.map((p) => p.playerProp.sport))]
      .filter(oddsApiSupportsSport)
      .filter((s) => !opts?.sports || opts.sports.includes(s as Sport)) as Sport[];

    for (const sport of sports) {
      const sportPicks = marketPicks.filter((p) => p.playerProp.sport === sport);
      // Closing lines only need sportsbook consensus (never PrizePicks/Underdog
      // lines), so prefer SportsGameOdds when configured to spend 0 Odds API credits.
      let res: FetchPropsResult | null = null;
      if (hasSgoKey && sportsGameOddsSupportsSport(sport)) {
        const sgoRes = await fetchSportsGameOddsProps(process.env.SPORTSGAMEODDS_API_KEY!, sport, {
          maxEvents: opts?.maxEventsPerSport ?? 12,
          eventFilter: opts?.eventFilter,
          ...(sport === "NFL" ? { slateDate: date, toSlate: toNflSlateDate } : {}),
        });
        if (sgoRes.status.ok && sgoRes.props.length > 0) {
          res = sgoRes;
        }
      }
      if (!res) {
        if (!hasOddsKey || oddsBlocked) continue;
        // Per game, buy only the markets of the picks being re-priced there; a
        // game without one costs nothing. (NFL) Only that slate's games.
        const closing = sportPicks.map((p) => p.playerProp);
        res = await withCreditKind("closing", () =>
          fetchPlayerProps(apiKey, sport, {
            maxEvents: opts?.maxEventsPerSport ?? 8,
            propTypesForEvent: (e) => marketsForEvent(closing, e),
            eventFilter: opts?.eventFilter,
            ...(sport === "NFL" ? { slateDate: date, toSlate: toNflSlateDate } : {}),
          }),
        );
        if (res.status.remaining != null) creditsRemaining = res.status.remaining;
        await recordOddsCredits(res.status.remaining, res.status.used);
      }
      await saveQuotes(res.quotes, new Date(), "closing");
      pricedGames.push(...res.pricedEvents);
      if (res.status.error) fetchError = res.status.error;
      if (res.props.length === 0) continue;
      propPicksUpdated += await recordPickClosings(sportPicks, res.props);
    }
  }

  return { ok: true, teamPicksUpdated, propPicksUpdated, creditsRemaining, pricedGames, ...(fetchError ? { error: fetchError } : {}) };
}

/** Write each pick's closing probability from freshly fetched closing props; returns how many were written. */
export async function recordPickClosings(picks: (Pick & { playerProp: PlayerProp })[], props: NormalizedProp[]): Promise<number> {
  let updated = 0;
  for (const pick of picks) {
    const pp = pick.playerProp;
    const sameGameAndMarket = props.filter(
      (x) =>
        x.propType === pp.propType &&
        ((teamsMatch(x.homeTeam, pp.team) && teamsMatch(x.awayTeam, pp.opponent)) ||
          (teamsMatch(x.homeTeam, pp.opponent) && teamsMatch(x.awayTeam, pp.team))),
    );
    const np = pickByName(sameGameAndMarket, pp.playerName, (x) => x.playerName);
    if (!np) continue;
    const line = playedLine(pp.line, pp.underdogLine);
    if (np.consensus) {
      // Never write an extrapolated curve guess as a real closing line:
      // if the played line sits beyond every line the closing books posted
      // (e.g. an Underdog alternate line 5+ yards past the books), moving
      // off the curve measures model extrapolation, not market movement.
      if (!pricedAt(np.consensus, line)) continue;
      const entryConsensus = consensusOf(parseSnapshot(pp.marketDataJson));
      const { entryProb, closingProb } = sideProbsAtLine(
        entryConsensus && pricedAt(entryConsensus, line) ? entryConsensus : null,
        np.consensus,
        line,
        pp.direction as Direction,
      );
      await prisma.pick.update({
        where: { id: pick.id },
        data: { closingProb, closingCapturedAt: new Date(), ...(entryProb != null ? { entryProb } : {}) },
      });
    } else {
      const pOverClose = np.noVigProbOver;
      const closingProb = pp.direction === "OVER" ? pOverClose : 1 - pOverClose;
      await prisma.pick.update({ where: { id: pick.id }, data: { closingProb, closingCapturedAt: new Date() } });
    }
    updated++;
  }
  return updated;
}
