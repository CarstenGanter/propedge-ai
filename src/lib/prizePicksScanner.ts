import { consensusOf, parseSnapshot, type MarketSnapshot } from "@/lib/marketSnapshot";
import { bestPrizePicksSide } from "@/lib/analysis/venues";
import { PRIZEPICKS_FIVE_FLEX_BAR, PRIZEPICKS_LEG_BAR, UNDERDOG_SIX_FLEX_BAR, valueVerdict } from "@/lib/analysis/pickemMath";
import { halfLineBracket } from "@/lib/analysis/halfLineBracket";
import type { ConsensusModel, LineReadSource } from "@/lib/analysis/marketConsensus";

export type PickemVenue = "prizepicks" | "underdog";

/** How a scanner leg was priced. HALF_LINES: a whole number priced from the books' half-lines either side (halfLineBracket). */
export type EdgeSource = LineReadSource | "HALF_LINES";

export const EDGE_SOURCE_LABEL: Record<EdgeSource, string> = {
  EXACT_LINE: "3-Book Exact",
  HALF_LINES: "Half-Lines",
  CURVE: "Curve",
};

/** Sort order of a leg's evidence: books' price at the line, then at the half-lines around it, then our curve. */
export const EDGE_SOURCE_RANK: Record<EdgeSource, number> = { EXACT_LINE: 0, HALF_LINES: 1, CURVE: 2 };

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
  source: EdgeSource;
  /** Independent pricing groups at the line played, or at the thinner of the two half-lines; 0 for a curve read. */
  lineGroups: number;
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

interface VenueSideRead {
  dir: "OVER" | "UNDER";
  prob: number;
  pPush: number;
  source: EdgeSource;
  lineGroups: number;
}

/**
 * The favoured side at a venue's line, or null when it isn't reliably priced.
 * A whole number no book posted is read from the half-lines either side when
 * both were posted; if those are too thin or disagree the leg is dropped
 * rather than handed back to the curve, which knows less than they do.
 */
function readVenueSide(snap: MarketSnapshot, consensus: ConsensusModel, venueLine: number, now: Date): VenueSideRead | null {
  const { dir, read } = bestPrizePicksSide(consensus, venueLine);
  if (read.source === "CURVE" && snap.quotes?.length) {
    const quotes = snap.quotes.map((q) => ({ ...q, lastUpdate: q.lastUpdate ?? snap.fetchedAt }));
    const bracket = halfLineBracket(quotes, venueLine, now);
    if (bracket) {
      if (!bracket.reliable) return null;
      const over = bracket.pOverGraded >= 0.5;
      return {
        dir: over ? "OVER" : "UNDER",
        prob: over ? bracket.pOverGraded : 1 - bracket.pOverGraded,
        pPush: bracket.pPush,
        source: "HALF_LINES",
        lineGroups: bracket.minGroups,
      };
    }
  }
  if (!read.priced || !read.reliable) return null;
  return { dir, prob: read.probAtVenue, pPush: read.pPush, source: read.source, lineGroups: read.exactLineGroups };
}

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
    const read = readVenueSide(snap!, consensus, venueLine, now);
    if (!read) continue;
    if (
      read.source === "CURVE" &&
      prop.propType === "Rushing Yards" &&
      Math.min(venueLine, consensus.referenceLine) <= MIN_RUSHING_CURVE_LINE
    ) {
      continue;
    }
    const value = read.prob / PRIZEPICKS_LEG_BAR;
    const flexValue = read.prob / (venue === "underdog" ? UNDERDOG_SIX_FLEX_BAR : PRIZEPICKS_FIVE_FLEX_BAR);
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
      direction: read.dir,
      prizePicksLine: venueLine,
      booksLine: consensus.referenceLine,
      prob: read.prob,
      pPush: read.pPush,
      value,
      flexValue,
      source: read.source,
      lineGroups: read.lineGroups,
      onBoard: boardPropIds.has(prop.id),
      venue,
    });
  }
  edges.sort((a, b) => EDGE_SOURCE_RANK[a.source] - EDGE_SOURCE_RANK[b.source] || b.flexValue - a.flexValue);
  return edges;
}

/**
 * Scan every pending prop on a slate for reliable, fresh (< 6h) PrizePicks
 * fixed-payout +EV edges (clearing the 5-Pick Flex 54.25% bar by at least +2%).
 * Exact-line 3-book edges sort first, then half-line reads, then curve reads, each by highest 5-Flex EV.
 */
export function scanPrizePicksEdges(
  props: ScannablePropRow[],
  boardPropIds: Set<string>,
  now = new Date(),
): PrizePicksEdge[] {
  return scanVenueEdges(props, boardPropIds, { now, venue: "prizepicks" });
}
