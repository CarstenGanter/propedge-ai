import { PRIZEPICKS_FLEX_PAYOUTS } from "@/lib/settlement";
import { EDGE_SOURCE_RANK, type PrizePicksEdge } from "@/lib/prizePicksScanner";
import { normalizeTeamName } from "@/lib/utils/teamName";

export interface CrossSportPrizePicksEdge extends PrizePicksEdge {
  sport: string;
  date: string;
  gameStartTime: string | null;
  playerTeamId: string | null;
}

export type FlexLegInput = number | { prob: number; pPush?: number };

export interface FlexSlipEconomics {
  legs: number;
  /** Top multiplier if every leg hits with no pushes (10x/9x for 5-Flex, 25x for 6-Flex, 6x for 4-Flex, 3x for 3-Flex). */
  topMultiplier: number;
  /** Exact expected return multiplier E[payout / stake] under 3-state (win, push, loss) reversion. */
  expectedReturn: number;
  /** Expected profit per $1 staked: expectedReturn - 1. */
  ev: number;
  /** Probability of any positive payout (including 1x push refunds). */
  pAnyCash: number;
  /** Probability of ending in net profit (payout > 1x stake). */
  pProfit: number;
  /** Probability every leg hits with zero pushes. */
  pFullHit: number;
  /** Probability at least one leg pushes (triggering a tier reversion). */
  pAnyPush: number;
  /** Geometric mean conditional leg win probability P(win | no push). */
  avgLegProb: number;
  /** Exact multi-outcome concave log-utility Quarter-Kelly bankroll fraction (0..0.08). */
  quarterKellyFraction: number;
}

/**
 * Exact 1D bisection for multi-outcome concave log-utility Kelly fraction:
 * maximizes g(f) = sum_k p_k * log(1 + f * r_k), where r_k = mult_k - 1.
 */
function exactKellyFraction(outcomes: { prob: number; netReturn: number }[]): number {
  const ev = outcomes.reduce((s, o) => s + o.prob * o.netReturn, 0);
  if (ev <= 0) return 0;
  // g'(f) = sum_k p_k * r_k / (1 + f * r_k); strictly decreasing on [0, 1).
  const deriv = (f: number) => outcomes.reduce((s, o) => s + (o.prob * o.netReturn) / Math.max(1e-9, 1 + f * o.netReturn), 0);
  let lo = 0;
  let hi = 0.99;
  if (deriv(hi) >= 0) return hi;
  for (let iter = 0; iter < 50; iter++) {
    const mid = 0.5 * (lo + hi);
    if (deriv(mid) > 0) lo = mid;
    else hi = mid;
  }
  return 0.5 * (lo + hi);
}

/**
 * Exact 3-state (win, push, loss) PrizePicks Flex slip economics (pure, tested).
 * Accounts for whole-number push tier reversion (e.g. 5-Flex -> 4-Flex -> 3-Flex
 * -> 2-Power -> 1x refund), dynamic top multipliers (e.g. 9x instead of 10x),
 * and computes exact multi-outcome Quarter-Kelly sizing via log-utility maximization.
 */
export function prizePicksFlexSlipEV(
  legs: FlexLegInput[],
  opts?: { topMultiplier?: number | null; payoutTable?: Record<number, Record<number, number>> },
): FlexSlipEconomics | null {
  const n = legs.length;
  const payoutTable = opts?.payoutTable ?? PRIZEPICKS_FLEX_PAYOUTS;
  const baseTable = payoutTable[n];
  if (!baseTable || n < 3) return null;

  const parsed = legs.map((l) => {
    const rawProb = typeof l === "number" ? l : l.prob;
    const rawPush = typeof l === "number" ? 0 : (l.pPush ?? 0);
    const prob = Math.max(1e-6, Math.min(1 - 1e-6, rawProb));
    const pPush = Math.max(0, Math.min(0.6, Number.isFinite(rawPush) ? rawPush : 0));
    return { prob, pPush };
  });

  const topMultiplier =
    opts?.topMultiplier != null && Number.isFinite(opts.topMultiplier) && opts.topMultiplier > 1
      ? opts.topMultiplier
      : (baseTable[n] ?? 1);

  // dp[active][hits] = probability of having `active` non-push legs with `hits` wins.
  let dp: number[][] = [[1]];
  for (const { prob, pPush } of parsed) {
    const pWin = (1 - pPush) * prob;
    const pLoss = (1 - pPush) * (1 - prob);
    const nextSize = dp.length + 1;
    const next = Array.from({ length: nextSize }, () => new Array<number>(nextSize).fill(0));
    for (let active = 0; active < dp.length; active++) {
      for (let hits = 0; hits <= active; hits++) {
        const mass = dp[active][hits];
        if (mass === 0) continue;
        // Push: active unchanged, hits unchanged
        next[active][hits] += mass * pPush;
        // Loss: active + 1, hits unchanged
        next[active + 1][hits] += mass * pLoss;
        // Win: active + 1, hits + 1
        next[active + 1][hits + 1] += mass * pWin;
      }
    }
    dp = next;
  }

  // Aggregate probabilities by exact payout multiplier so Kelly has exact discrete outcomes.
  const byMult = new Map<number, number>();
  let expectedReturn = 0;
  let pAnyCash = 0;
  let pProfit = 0;

  for (let active = 0; active <= n; active++) {
    for (let hits = 0; hits <= active; hits++) {
      const pk = dp[active][hits];
      if (pk === 0) continue;
      let mult: number;
      if (active < 2) {
        // PrizePicks refunds slips reduced below 2 active legs.
        mult = 1;
      } else if (active === n && hits === n) {
        mult = topMultiplier;
      } else {
        mult = payoutTable[active]?.[hits] ?? 0;
      }
      expectedReturn += pk * mult;
      if (mult > 0) pAnyCash += pk;
      if (mult > 1) pProfit += pk;
      byMult.set(mult, (byMult.get(mult) ?? 0) + pk);
    }
  }

  const ev = expectedReturn - 1;
  const outcomes = [...byMult.entries()].map(([mult, prob]) => ({ prob, netReturn: mult - 1 }));
  const fullKelly = exactKellyFraction(outcomes);
  const quarterKellyFraction = ev > 0 ? Math.min(0.08, Math.max(0, 0.25 * fullKelly)) : 0;

  const avgLegProb = Math.pow(
    parsed.reduce((acc, l) => acc * l.prob, 1),
    1 / n,
  );
  const pNoPush = parsed.reduce((acc, l) => acc * (1 - l.pPush), 1);

  return {
    legs: n,
    topMultiplier,
    expectedReturn,
    ev,
    pAnyCash,
    pProfit,
    pFullHit: dp[n][n],
    pAnyPush: 1 - pNoPush,
    avgLegProb,
    quarterKellyFraction,
  };
}

/** Smallest stake ever recommended; a bankroll below it can't be staked. */
export const MIN_ENTRY = 1;

/**
 * Recommended dollar stake from Quarter-Kelly, rounded to $0.50 increments.
 * Returns 0 when EV <= 0, or when the bankroll can't cover MIN_ENTRY: Kelly is
 * a share of what you have, and it used to answer a lost bankroll with the
 * default stake.
 */
export function recommendedFlexStake(bankroll: number, quarterKellyFraction: number): number {
  if (quarterKellyFraction <= 0 || !(bankroll >= MIN_ENTRY)) return 0;
  const raw = bankroll * quarterKellyFraction;
  const rounded = Math.round(raw * 2) / 2;
  const maxSafe = Math.max(MIN_ENTRY, Math.floor(bankroll * 0.1 * 2) / 2);
  return Math.max(MIN_ENTRY, Math.min(maxSafe, rounded));
}

function gameKey(edge: CrossSportPrizePicksEdge): string {
  const pair = [normalizeTeamName(edge.team), normalizeTeamName(edge.opponent)].sort().join("~");
  return `${edge.sport}:${edge.date}:${pair}`;
}

/**
 * True when a set of legs is guaranteed to span at least 2 distinct teams (required by PrizePicks).
 * Legs in different games are always from different teams. Within a single game,
 * Odds API props store the home team in `team` for both sides, so we require verified
 * `playerTeamId`s showing >= 2 distinct teams (matching slipBuilder.spansTwoTeams).
 */
export function hasTwoTeams(edges: CrossSportPrizePicksEdge[]): boolean {
  if (edges.length < 2) return false;
  if (new Set(edges.map(gameKey)).size >= 2) return true;
  if (edges.every((e) => e.playerTeamId != null)) {
    return new Set(edges.map((e) => `${e.sport}:${e.playerTeamId}`)).size >= 2;
  }
  return false;
}

export interface FlexCorrelationNote {
  kind: "negative" | "positive";
  legA: string;
  legB: string;
  reason: string;
}

const COMPETING_STATS = new Set(["Points", "Rebounds", "Receptions", "Receiving Yards", "Rushing Yards"]);

/**
 * Flag same-team / same-game correlation traps and positive stacks on a Flex slip.
 * Because Flex payouts are convex (0, 0, 0, 0.4x, 2x, 10x), even a single
 * negatively correlated pair (rho ≈ -0.3) cuts 5-Flex EV by ~8 percentage points.
 */
export function detectFlexCorrelationWarnings(edges: CrossSportPrizePicksEdge[]): FlexCorrelationNote[] {
  const notes: FlexCorrelationNote[] = [];
  for (let i = 0; i < edges.length; i++) {
    for (let j = i + 1; j < edges.length; j++) {
      const a = edges[i];
      const b = edges[j];
      if (gameKey(a) !== gameKey(b)) continue;
      const sameTeam =
        a.playerTeamId != null && b.playerTeamId != null
          ? a.playerTeamId === b.playerTeamId
          : normalizeTeamName(a.team) === normalizeTeamName(b.team) && a.playerTeamId == null && b.playerTeamId == null;
      if (!sameTeam) continue;

      // Positive stack: playmaker Assists/Passing Yards + teammate Points/Receiving Yards in same direction.
      const isPlaymakerStack =
        ((a.propType === "Assists" && b.propType === "Points") ||
          (b.propType === "Assists" && a.propType === "Points") ||
          (a.propType === "Passing Yards" && (b.propType === "Receiving Yards" || b.propType === "Receptions")) ||
          (b.propType === "Passing Yards" && (a.propType === "Receiving Yards" || a.propType === "Receptions"))) &&
        a.direction === b.direction;

      if (isPlaymakerStack) {
        notes.push({
          kind: "positive",
          legA: a.playerName,
          legB: b.playerName,
          reason: `Positive stack (${a.propType} + ${b.propType} ${a.direction}) — boosts Flex hit rate if PrizePicks keeps full payout.`,
        });
        continue;
      }

      // Negative correlation trap: same-team teammates competing for the same finite volume stat in the same direction,
      // OR playmaker vs scorer in opposite directions.
      const isCompetingVolume = a.propType === b.propType && COMPETING_STATS.has(a.propType) && a.direction === b.direction;
      const isOppositeStack =
        ((a.propType === "Assists" && b.propType === "Points") ||
          (b.propType === "Assists" && a.propType === "Points") ||
          (a.propType === "Passing Yards" && (b.propType === "Receiving Yards" || b.propType === "Receptions")) ||
          (b.propType === "Passing Yards" && (a.propType === "Receiving Yards" || a.propType === "Receptions"))) &&
        a.direction !== b.direction;

      if (isCompetingVolume || isOppositeStack) {
        notes.push({
          kind: "negative",
          legA: a.playerName,
          legB: b.playerName,
          reason: isCompetingVolume
            ? `Negative correlation risk: ${a.playerName} & ${b.playerName} compete for the same ${a.propType} (${a.direction}) — cuts Flex EV sharply.`
            : `Negative correlation risk: ${a.playerName} (${a.propType} ${a.direction}) vs ${b.playerName} (${b.propType} ${b.direction}) work against each other.`,
        });
      }
    }
  }
  return notes;
}

export interface BestFlexSlipSelection {
  /** Deduplicated candidate edges (at most one prop per player), sorted best-first. */
  candidates: CrossSportPrizePicksEdge[];
  /** Auto-selected best slip (up to targetLegs, respecting 1 prop/player and 2+ teams). */
  selected: CrossSportPrizePicksEdge[];
  /** Exact push-aware economics for the selected slip (null if fewer than 3 legs). */
  economics: FlexSlipEconomics | null;
  /** Sport counts in the selected slip (e.g. { NFL: 3, NBA: 2 }). */
  sportCounts: Record<string, number>;
  /** True when selected.length === targetLegs, spans 2+ teams, and push-aware EV > 0. */
  ready: boolean;
  /** How many more legs are needed to reach targetLegs. */
  shortBy: number;
}

/**
 * Pool fresh PrizePicks edges across sports, keep the strongest prop per player,
 * and select the highest-EV slip up to `targetLegs` (default 5-Flex; automatically
 * upgrades to 6-Flex when `targetLegs === 6` or caller requests 6) that satisfies
 * PrizePicks' 2+ team requirement and clears push-aware EV > 0.
 */
export function selectBestFlexSlip(
  edges: CrossSportPrizePicksEdge[],
  targetLegs = 5,
  opts?: { topMultiplier?: number | null; payoutTable?: Record<number, Record<number, number>> },
): BestFlexSlipSelection {
  const sorted = [...edges].sort(
    (a, b) =>
      EDGE_SOURCE_RANK[a.source] - EDGE_SOURCE_RANK[b.source] ||
      b.flexValue - a.flexValue ||
      b.prob - a.prob,
  );

  // PrizePicks only allows one prop per player on a slip.
  const seenPlayers = new Set<string>();
  const candidates: CrossSportPrizePicksEdge[] = [];
  for (const edge of sorted) {
    const key = `${edge.sport}:${edge.playerName.trim().toLowerCase()}`;
    if (seenPlayers.has(key)) continue;
    seenPlayers.add(key);
    candidates.push(edge);
  }

  let selected = candidates.slice(0, targetLegs);

  // Enforce the 2+ teams rule: if all selected legs are in one game/team, swap the
  // last leg with the strongest candidate from a different game or verified other team.
  if (selected.length >= 2 && !hasTwoTeams(selected)) {
    const firstGame = gameKey(selected[0]);
    const firstTeamId = selected[0].playerTeamId;
    const otherEdge = candidates.slice(selected.length).find((e) => {
      if (gameKey(e) !== firstGame) return true;
      return firstTeamId != null && e.playerTeamId != null && e.playerTeamId !== firstTeamId;
    });
    if (otherEdge) {
      selected = [...selected.slice(0, -1), otherEdge];
    }
  }

  const sportCounts: Record<string, number> = {};
  for (const e of selected) {
    sportCounts[e.sport] = (sportCounts[e.sport] ?? 0) + 1;
  }

  const economics =
    selected.length >= 3
      ? prizePicksFlexSlipEV(
          selected.map((e) => ({ prob: e.prob, pPush: e.pPush })),
          opts,
        )
      : null;

  return {
    candidates,
    selected,
    economics,
    sportCounts,
    ready: selected.length >= targetLegs && hasTwoTeams(selected) && economics != null && economics.ev > 0,
    shortBy: Math.max(0, targetLegs - selected.length),
  };
}
