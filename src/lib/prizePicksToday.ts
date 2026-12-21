import "server-only";
import { prisma } from "@/lib/db/client";
import { scanVenueEdges, type PickemVenue } from "@/lib/prizePicksScanner";
import { UNDERDOG_FLEX_PAYOUTS } from "@/lib/analysis/pickemMath";
import { PRIZEPICKS_FLEX_PAYOUTS } from "@/lib/settlement";
import { addDaysToSlate } from "@/lib/utils/dates";
import { todayNbaSlate } from "@/lib/nba/slate";
import {
  selectBestFlexSlip,
  type BestFlexSlipSelection,
  type CrossSportPrizePicksEdge,
} from "./prizePicksFlexBuilder";

export interface TodayFlexPool {
  today: string;
  venue: PickemVenue;
  selection: BestFlexSlipSelection;
  scannedPropsBySport: Record<string, number>;
  totalScannedProps: number;
}

/**
 * Load all fresh (< 6h) +EV pick'em edges across upcoming NFL + NBA + NHL props
 * for PrizePicks or Underdog without spending any Odds API credits.
 *
 * Pass `minFlexValue: 1.0` to include every strictly +EV leg above break-even
 * (e.g. >= 54.25% PP / >= 53.82% UD) so slip-level builders can pair strong
 * anchors with solid positive filler legs under a strict total-slip EV gate.
 */
export async function getTodayVenueFlexPool(
  venue: PickemVenue,
  opts?: { now?: Date; minFlexValue?: number },
): Promise<TodayFlexPool> {
  const now = opts?.now ?? new Date();
  const today = todayNbaSlate(now);
  const tomorrow = addDaysToSlate(today, 1);
  const venueToken = venue === "underdog" ? '"underdog"' : '"prizepicks"';

  const props = await prisma.playerProp.findMany({
    where: {
      isDemo: false,
      status: "pending",
      sport: { in: ["NFL", "NBA", "NHL"] },
      date: { in: [today, tomorrow] },
      marketDataJson: { contains: venueToken },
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

  const edges = scanVenueEdges(upcoming, boardPropIds, {
    now,
    venue,
    minFlexValue: opts?.minFlexValue,
  });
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

  const payoutTable = venue === "underdog" ? UNDERDOG_FLEX_PAYOUTS : PRIZEPICKS_FLEX_PAYOUTS;

  return {
    today,
    venue,
    selection: selectBestFlexSlip(crossSportEdges, crossSportEdges.length >= 6 ? 6 : 5, {
      payoutTable,
    }),
    scannedPropsBySport,
    totalScannedProps: upcoming.length,
  };
}

/**
 * Load all fresh (< 6h) PrizePicks +EV edges across upcoming NFL + NBA + NHL props
 * for today (and tomorrow's early-posted slate) without spending any Odds API credits.
 * Includes strictly +EV legs (>= 54.25% break-even) so strong anchors can pair
 * with positive filler legs while slip EV stays strictly verified.
 */
export async function getTodayCrossSportFlexPool(now = new Date()): Promise<TodayFlexPool> {
  return getTodayVenueFlexPool("prizepicks", { now, minFlexValue: 1.0 });
}
