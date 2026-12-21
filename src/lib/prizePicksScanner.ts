import { consensusOf, parseSnapshot } from "@/lib/marketSnapshot";
import { bestPrizePicksSide, prizePicksFlexValue, prizePicksValue } from "@/lib/analysis/venues";
import { UNDERDOG_SIX_FLEX_BAR, valueVerdict } from "@/lib/analysis/pickemMath";
import type { LineReadSource } from "@/lib/analysis/marketConsensus";

export type PickemVenue = "prizepicks" | "underdog";

export interface PrizePicksEdge {
  propId: string;
  playerName: string;
  team: string;
  opponent: string;
  propType: string;
  direction: "OVER" | "UNDER";
  /** Venue line (PrizePicks or Underdog depending on scanner venue). */
  prizePicksLine: number;
  booksLine: number;
  prob: number;
  /** Probability of landing exactly on a whole-number count line (push/revert). */
  pPush: number;
  value: number;
  flexValue: number;
  source: LineReadSource;
  onBoard: boolean;
  /** Which pick'em venue this edge was priced against (default "prizepicks"). */
  venue?: PickemVenue;
}

export interface ScannablePropRow {
  id: string;
  playerName: string;
  team: string;
  opponent: string;
  propType: string;
  line: number;
  marketDataJson: string | null;
}

/**
 * Rushing Yards lines at or below this threshold are predominantly pocket QBs,
 * whose rushing outcomes are heavily zero-inflated and left-skewed by kneel-downs
 * (e.g. -1 to -3 yds). Symmetric curve extrapolation badly overstates edges here;
 * exact-line 3-book prices are still allowed because sportsbooks price kneel-downs in.
 */
export const MIN_RUSHING_CURVE_LINE = 7.5;

/**
 * Scan every pending prop on a slate for reliable, fresh (< 6h) fixed-payout
 * pick'em edges on PrizePicks or Underdog.
 *
 * By default (`minFlexValue` omitted), requires each leg to clear the bar by
 * +2% (`valueVerdict === "edge"`). Pass `minFlexValue: 1.0` for slip-level
 * builders (like Auto-Scout) that keep every strictly +EV leg above break-even
 * and enforce a stricter net-slip EV threshold (+3%+) across the full slip.
 */
export function scanVenueEdges(
  props: ScannablePropRow[],
  boardPropIds: Set<string>,
  opts?: {
    now?: Date;
    venue?: PickemVenue;
    /** Minimum per-leg flexValue ratio (e.g. 1.0 = strictly above break-even). Omit for default +2% per-leg bar. */
    minFlexValue?: number;
  },
): PrizePicksEdge[] {
  const now = opts?.now ?? new Date();
  const venue: PickemVenue = opts?.venue ?? "prizepicks";
  const edges: PrizePicksEdge[] = [];
  for (const prop of props) {
    const snap = parseSnapshot(prop.marketDataJson);
    const venueLine = venue === "underdog" ? snap?.venues?.underdog : snap?.venues?.prizepicks;
    if (venueLine == null) continue;
    const consensus = consensusOf(snap, { asOf: now });
    if (!consensus) continue;
    const best = bestPrizePicksSide(consensus, venueLine);
    if (!best.read.priced || !best.read.reliable) continue;
    if (
      best.read.source === "CURVE" &&
      prop.propType === "Rushing Yards" &&
      Math.min(venueLine, consensus.referenceLine) <= MIN_RUSHING_CURVE_LINE
    ) {
      continue;
    }
    const value = prizePicksValue(best.read);
    const flexValue =
      venue === "underdog"
        ? best.read.probAtVenue / UNDERDOG_SIX_FLEX_BAR
        : prizePicksFlexValue(best.read);
    if (opts?.minFlexValue != null) {
      if (flexValue < opts.minFlexValue) continue;
    } else if (valueVerdict(flexValue) !== "edge") {
      continue;
    }
    edges.push({
      propId: prop.id,
      playerName: prop.playerName,
      team: prop.team,
      opponent: prop.opponent,
      propType: prop.propType,
      direction: best.dir,
      prizePicksLine: venueLine,
      booksLine: consensus.referenceLine,
      prob: best.read.probAtVenue,
      pPush: best.read.pPush,
      value,
      flexValue,
      source: best.read.source,
      onBoard: boardPropIds.has(prop.id),
      venue,
    });
  }
  edges.sort(
    (a, b) =>
      (a.source === "EXACT_LINE" ? 0 : 1) - (b.source === "EXACT_LINE" ? 0 : 1) ||
      b.flexValue - a.flexValue,
  );
  return edges;
}

/**
 * Scan every pending prop on a slate for reliable, fresh (< 6h) PrizePicks
 * fixed-payout +EV edges (clearing the 5-Pick Flex 54.25% bar by at least +2%).
 * Exact-line 3-book edges sort ahead of curve reads, then by highest 5-Flex EV.
 */
export function scanPrizePicksEdges(
  props: ScannablePropRow[],
  boardPropIds: Set<string>,
  now = new Date(),
): PrizePicksEdge[] {
  return scanVenueEdges(props, boardPropIds, { now, venue: "prizepicks" });
}
