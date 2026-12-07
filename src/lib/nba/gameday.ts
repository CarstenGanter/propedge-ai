import "server-only";
import { prisma } from "@/lib/db/client";
import { getPicksForDate } from "@/lib/queries";
import { getSettings } from "@/lib/settings";
import { hasKey } from "@/lib/providers/config";
import { getOddsCredits } from "@/lib/providerCache";
import { addDaysToSlate } from "@/lib/utils/dates";
import { consensusOf, parseSnapshot } from "@/lib/marketSnapshot";
import { bestPrizePicksSide, prizePicksFlexValue, prizePicksValue } from "@/lib/analysis/venues";
import { valueVerdict } from "@/lib/analysis/pickemMath";
import type { LineReadSource } from "@/lib/analysis/marketConsensus";
import { teamsMatch } from "@/lib/utils/teamName";
import { fetchLeagueInjuries, type PlayerInjuryEntry } from "@/lib/providers/live/espnInjuries";
import type { SerializedPick } from "@/lib/dto";
import type { ScoringProfile } from "@/types";
import { findNbaGame, getNbaSlate, previousNbaSlateDate, resolveNbaSlateDate, type NbaGame } from "./schedule";
import { NBA_DEFAULT_MARKETS, NBA_DEFAULT_MAX_GAMES } from "./slate";

export interface NbaPrizePicksEdge {
  propId: string;
  playerName: string;
  team: string;
  opponent: string;
  propType: string;
  direction: "OVER" | "UNDER";
  prizePicksLine: number;
  booksLine: number;
  prob: number;
  value: number;
  flexValue: number;
  source: LineReadSource;
  onBoard: boolean;
}

export interface NbaGameInjuries {
  away: PlayerInjuryEntry[];
  home: PlayerInjuryEntry[];
  outCount: number;
  gtdCount: number;
}

export interface NbaGamedayGame {
  game: NbaGame;
  started: boolean;
  picks: SerializedPick[];
  injuries: NbaGameInjuries;
}

export interface NbaGamedayData {
  date: string;
  isToday: boolean;
  games: NbaGamedayGame[];
  unmatchedPicks: SerializedPick[];
  /** Reliable PrizePicks fixed-multiplier +EV edges across ALL stored NBA props on this date (even if not on Underdog). */
  prizePicksEdges: NbaPrizePicksEdge[];
  prevDate: string | null;
  nextDate: string | null;
  pickCount: number;
  pendingPropCount: number;
  credits: { remaining: number; at: string } | null;
  settings: {
    defaultMarkets: string[];
    defaultMaxGames: number;
    floor: number;
    profile: ScoringProfile;
    defaultStake: number;
    oddsConfigured: boolean;
    nbaEnabled: boolean;
    demoMode: boolean;
    enableWebResearch: boolean;
  };
}

const STATUS_RANK: Record<PlayerInjuryEntry["status"], number> = {
  out: 0,
  doubtful: 1,
  questionable: 2,
  active: 3,
};

function injuriesForTeam(all: PlayerInjuryEntry[], teamName: string): PlayerInjuryEntry[] {
  return all
    .filter((i) => i.status !== "active" && teamsMatch(i.teamName, teamName))
    .sort((a, b) => STATUS_RANK[a.status] - STATUS_RANK[b.status] || a.playerName.localeCompare(b.playerName));
}

/** Everything `/nba` needs for a game night (reads stored props/picks + cached ESPN schedule & free injuries). */
export async function getNbaGamedayData(date: string, today: string): Promise<NbaGamedayData> {
  const [slate, picksAll, pendingProps, settings, credits, prevDate, nextResolved, leagueInjuries] = await Promise.all([
    getNbaSlate(date),
    getPicksForDate(date),
    prisma.playerProp.findMany({
      where: { date, sport: "NBA", status: "pending" },
      select: {
        id: true,
        playerName: true,
        team: true,
        opponent: true,
        propType: true,
        line: true,
        marketDataJson: true,
      },
    }),
    getSettings(),
    getOddsCredits(),
    previousNbaSlateDate(date),
    resolveNbaSlateDate(addDaysToSlate(date, 1)),
    fetchLeagueInjuries("basketball", "nba").catch(() => [] as PlayerInjuryEntry[]),
  ]);

  const picks = picksAll.filter((p) => p.prop.sport === "NBA");
  const boardPropIds = new Set(picks.map((p) => p.playerPropId));
  const matched = new Set<string>();

  const games: NbaGamedayGame[] = slate.map((game) => {
    const gamePicks = picks.filter((p) => {
      const g = findNbaGame([game], p.prop.team, p.prop.opponent);
      if (g) matched.add(p.id);
      return Boolean(g);
    });
    const awayInj = injuriesForTeam(leagueInjuries, game.away.name);
    const homeInj = injuriesForTeam(leagueInjuries, game.home.name);
    const allInj = [...awayInj, ...homeInj];
    const outCount = allInj.filter((i) => i.status === "out" || i.status === "doubtful").length;
    const gtdCount = allInj.filter((i) => i.status === "questionable").length;
    return {
      game,
      started: Date.parse(game.tipoffISO) <= Date.now(),
      picks: gamePicks,
      injuries: { away: awayInj, home: homeInj, outCount, gtdCount },
    };
  });

  // Scan ALL stored pending NBA props for reliable, fresh (<6h) PrizePicks fixed-payout +EV edges.
  const now = new Date();
  const prizePicksEdges: NbaPrizePicksEdge[] = [];
  for (const prop of pendingProps) {
    const snap = parseSnapshot(prop.marketDataJson);
    const ppLine = snap?.venues?.prizepicks;
    if (ppLine == null) continue;
    const consensus = consensusOf(snap, { asOf: now });
    if (!consensus) continue;
    const best = bestPrizePicksSide(consensus, ppLine);
    if (!best.read.priced || !best.read.reliable) continue;
    const value = prizePicksValue(best.read);
    const flexValue = prizePicksFlexValue(best.read);
    if (valueVerdict(flexValue) !== "edge") continue;
    prizePicksEdges.push({
      propId: prop.id,
      playerName: prop.playerName,
      team: prop.team,
      opponent: prop.opponent,
      propType: prop.propType,
      direction: best.dir,
      prizePicksLine: ppLine,
      booksLine: consensus.referenceLine,
      prob: best.read.probAtVenue,
      value,
      flexValue,
      source: best.read.source,
      onBoard: boardPropIds.has(prop.id),
    });
  }
  prizePicksEdges.sort((a, b) => (a.source === "EXACT_LINE" ? 0 : 1) - (b.source === "EXACT_LINE" ? 0 : 1) || b.flexValue - a.flexValue);

  return {
    date,
    isToday: date === today,
    games,
    unmatchedPicks: picks.filter((p) => !matched.has(p.id)),
    prizePicksEdges,
    prevDate,
    nextDate: nextResolved?.date ?? null,
    pickCount: picks.length,
    pendingPropCount: pendingProps.length,
    credits,
    settings: {
      defaultMarkets: [...NBA_DEFAULT_MARKETS],
      defaultMaxGames: NBA_DEFAULT_MAX_GAMES,
      floor: settings.oddsCreditFloor,
      profile: settings.scoringProfile,
      defaultStake: settings.defaultStake,
      oddsConfigured: hasKey("ODDS_API_KEY"),
      nbaEnabled: settings.sportsEnabled.includes("NBA"),
      demoMode: settings.demoMode,
      enableWebResearch: settings.enableWebResearch,
    },
  };
}
