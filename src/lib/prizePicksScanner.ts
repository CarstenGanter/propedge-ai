import { consensusOf, parseSnapshot } from "@/lib/marketSnapshot";
import { bestPrizePicksSide, prizePicksFlexValue, prizePicksValue } from "@/lib/analysis/venues";
import { valueVerdict } from "@/lib/analysis/pickemMath";
import type { LineReadSource } from "@/lib/analysis/marketConsensus";

export interface PrizePicksEdge {
  propId: string;
  playerName: string;
  team: string;
  opponent: string;
  propType: string;
  direction: "OVER" | "UNDER";
  prizePicksLine: number;
  booksLine: number;
  prob: number;
  /** Probability of landing exactly on a whole-number count line (push/revert). */
  pPush: number;
  value: number;
  flexValue: number;
  source: LineReadSource;
  onBoard: boolean;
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
 * Scan every pending prop on a slate for reliable, fresh (< 6h) PrizePicks
 * fixed-payout +EV edges (clearing the 5-Pick Flex 54.25% bar by at least +2%).
 * Exact-line 3-book edges sort ahead of curve reads, then by highest 5-Flex EV.
 */
export function scanPrizePicksEdges(
  props: ScannablePropRow[],
  boardPropIds: Set<string>,
  now = new Date(),
): PrizePicksEdge[] {
  const edges: PrizePicksEdge[] = [];
  for (const prop of props) {
    const snap = parseSnapshot(prop.marketDataJson);
    const ppLine = snap?.venues?.prizepicks;
    if (ppLine == null) continue;
    const consensus = consensusOf(snap, { asOf: now });
    if (!consensus) continue;
    const best = bestPrizePicksSide(consensus, ppLine);
    if (!best.read.priced || !best.read.reliable) continue;
    if (
      best.read.source === "CURVE" &&
      prop.propType === "Rushing Yards" &&
      Math.min(ppLine, consensus.referenceLine) <= MIN_RUSHING_CURVE_LINE
    ) {
      continue;
    }
    const value = prizePicksValue(best.read);
    const flexValue = prizePicksFlexValue(best.read);
    if (valueVerdict(flexValue) !== "edge") continue;
    edges.push({
      propId: prop.id,
      playerName: prop.playerName,
      team: prop.team,
      opponent: prop.opponent,
      propType: prop.propType,
      direction: best.dir,
      prizePicksLine: ppLine,
      booksLine: consensus.referenceLine,
      prob: best.read.probAtVenue,
      pPush: best.read.pPush,
      value,
      flexValue,
      source: best.read.source,
      onBoard: boardPropIds.has(prop.id),
    });
  }
  edges.sort(
    (a, b) =>
      (a.source === "EXACT_LINE" ? 0 : 1) - (b.source === "EXACT_LINE" ? 0 : 1) ||
      b.flexValue - a.flexValue,
  );
  return edges;
}
