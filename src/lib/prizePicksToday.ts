import "server-only";
import { prisma } from "@/lib/db/client";
import { scanPrizePicksEdges } from "@/lib/prizePicksScanner";
import { addDaysToSlate } from "@/lib/utils/dates";
import { todayNbaSlate } from "@/lib/nba/slate";
import {
  selectBestFlexSlip,
  type BestFlexSlipSelection,
  type CrossSportPrizePicksEdge,
} from "./prizePicksFlexBuilder";

export interface TodayFlexPool {
  today: string;
  selection: BestFlexSlipSelection;
  scannedPropsBySport: Record<string, number>;
  totalScannedProps: number;
}

/**
 * Load all fresh (< 6h) PrizePicks +EV edges across upcoming NFL + NBA props
 * for today (and tomorrow's early-posted slate) without spending any Odds API credits.
 */
export async function getTodayCrossSportFlexPool(now = new Date()): Promise<TodayFlexPool> {
  const today = todayNbaSlate(now);
  const tomorrow = addDaysToSlate(today, 1);

  const props = await prisma.playerProp.findMany({
    where: {
      isDemo: false,
      status: "pending",
      sport: { in: ["NFL", "NBA"] },
      date: { in: [today, tomorrow] },
      marketDataJson: { contains: '"prizepicks"' },
    },
    select: {
      id: true,
      date: true,
      sport: true,
      playerName: true,
      team: true,
      opponent: true,
      propType: true,
      line: true,
      gameStartTime: true,
      playerTeamId: true,
      marketDataJson: true,
      picks: { select: { id: true } },
    },
  });

  // Ignore games that have already started (small 5-minute buffer for tipoff drift).
  const cutoffMs = now.getTime() - 5 * 60_000;
  const upcoming = props.filter((p) => !p.gameStartTime || p.gameStartTime.getTime() >= cutoffMs);

  const scannedPropsBySport: Record<string, number> = {};
  for (const p of upcoming) {
    scannedPropsBySport[p.sport] = (scannedPropsBySport[p.sport] ?? 0) + 1;
  }

  const boardPropIds = new Set(upcoming.filter((p) => p.picks.length > 0).map((p) => p.id));
  const byId = new Map(upcoming.map((p) => [p.id, p]));

  const edges = scanPrizePicksEdges(upcoming, boardPropIds, now);
  const crossSportEdges: CrossSportPrizePicksEdge[] = edges.map((e) => {
    const row = byId.get(e.propId)!;
    return {
      ...e,
      sport: row.sport,
      date: row.date,
      gameStartTime: row.gameStartTime?.toISOString() ?? null,
      playerTeamId: row.playerTeamId,
    };
  });

  return {
    today,
    selection: selectBestFlexSlip(crossSportEdges, crossSportEdges.length >= 6 ? 6 : 5),
    scannedPropsBySport,
    totalScannedProps: upcoming.length,
  };
}
