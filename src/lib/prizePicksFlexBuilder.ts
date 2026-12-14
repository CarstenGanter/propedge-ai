import { PRIZEPICKS_FLEX_PAYOUTS } from "@/lib/settlement";
import type { PrizePicksEdge } from "@/lib/prizePicksScanner";
import { normalizeTeamName } from "@/lib/utils/teamName";

export interface CrossSportPrizePicksEdge extends PrizePicksEdge {
  sport: string;
  date: string;
  gameStartTime: string | null;
  playerTeamId: string | null;
}

export interface FlexSlipEconomics {
  legs: number;
  /** Top multiplier if every leg hits (10x for 5-Flex, 25x for 6-Flex, 5x for 4-Flex, 2.25x for 3-Flex). */
  topMultiplier: number;
  /** Exact expected return multiplier E[payout / stake] under independent leg probabilities. */
  expectedReturn: number;
  /** Expected profit per $1 staked: expectedReturn - 1. */
  ev: number;
  /** Probability of any positive payout (3+/5 on 5-Flex, 4+/6 on 6-Flex, etc.). */
  pAnyCash: number;
  /** Probability of ending in net profit (payout > 1x stake: 4+/5 on 5-Flex, 5+/6 on 6-Flex). */
  pProfit: number;
  /** Probability every leg hits. */
  pFullHit: number;
  /** Geometric mean leg win probability. */
  avgLegProb: number;
  /** Multi-outcome Quarter-Kelly bankroll fraction (0..0.08). */
  quarterKellyFraction: number;
}

/**
 * Exact multi-outcome PrizePicks Flex slip economics for arbitrary per-leg win
 * probabilities (pure, tested). Uses exact Poisson-binomial DP over the
 * PRIZEPICKS_FLEX_PAYOUTS tier table rather than assuming equal leg probabilities.
 */
export function prizePicksFlexSlipEV(probs: number[]): FlexSlipEconomics | null {
  const n = probs.length;
  const table = PRIZEPICKS_FLEX_PAYOUTS[n];
  if (!table || n < 3) return null;

  const clamped = probs.map((p) => Math.max(1e-6, Math.min(1 - 1e-6, p)));
  // dp[k] = probability of exactly k hits out of the processed legs.
  let dp = [1];
  for (const p of clamped) {
    const next = new Array<number>(dp.length + 1).fill(0);
    for (let k = 0; k < dp.length; k++) {
      next[k] += dp[k] * (1 - p);
      next[k + 1] += dp[k] * p;
    }
    dp = next;
  }

  let expectedReturn = 0;
  let expectedReturnSq = 0;
  let pAnyCash = 0;
  let pProfit = 0;
  for (let k = 0; k <= n; k++) {
    const mult = table[k] ?? 0;
    const pk = dp[k];
    expectedReturn += pk * mult;
    expectedReturnSq += pk * mult * mult;
    if (mult > 0) pAnyCash += pk;
    if (mult > 1) pProfit += pk;
  }

  const ev = expectedReturn - 1;
  const variance = Math.max(1e-6, expectedReturnSq - expectedReturn * expectedReturn);
  // Multi-outcome Kelly approximation: f* ≈ EV / Var(R); quarter-Kelly capped at 8%.
  const quarterKellyFraction = ev > 0 ? Math.min(0.08, Math.max(0, 0.25 * (ev / variance))) : 0;
  const avgLegProb = Math.pow(
    clamped.reduce((acc, p) => acc * p, 1),
    1 / n,
  );

  return {
    legs: n,
    topMultiplier: table[n] ?? 1,
    expectedReturn,
    ev,
    pAnyCash,
    pProfit,
    pFullHit: dp[n],
    avgLegProb,
    quarterKellyFraction,
  };
}

/** Recommended dollar stake from Quarter-Kelly, rounded cleanly to $0.50 increments (min $1). */
export function recommendedFlexStake(bankroll: number, quarterKellyFraction: number, fallbackStake = 2): number {
  if (!Number.isFinite(bankroll) || bankroll <= 0) return fallbackStake;
  if (quarterKellyFraction <= 0) return Math.min(fallbackStake, Math.max(1, Math.floor(bankroll * 0.05)));
  const raw = bankroll * quarterKellyFraction;
  const rounded = Math.round(raw * 2) / 2;
  const maxSafe = Math.max(1, Math.floor(bankroll * 0.1 * 2) / 2);
  return Math.max(1, Math.min(maxSafe, rounded));
}

function teamIdentity(edge: CrossSportPrizePicksEdge): string {
  if (edge.playerTeamId) return `${edge.sport}:${edge.playerTeamId}`;
  return `${edge.sport}:${normalizeTeamName(edge.team)}`;
}

/** True when a set of legs spans at least 2 distinct teams/games (required by PrizePicks). */
export function hasTwoTeams(edges: CrossSportPrizePicksEdge[]): boolean {
  return new Set(edges.map(teamIdentity)).size >= 2;
}

export interface BestFlexSlipSelection {
  /** Deduplicated candidate edges (at most one prop per player), sorted best-first. */
  candidates: CrossSportPrizePicksEdge[];
  /** Auto-selected best slip (up to targetLegs, respecting 1 prop/player and 2+ teams). */
  selected: CrossSportPrizePicksEdge[];
  /** Exact economics for the selected slip (null if fewer than 3 legs). */
  economics: FlexSlipEconomics | null;
  /** Sport counts in the selected slip (e.g. { NFL: 3, NBA: 2 }). */
  sportCounts: Record<string, number>;
  /** True when selected.length === targetLegs and spans 2+ teams. */
  ready: boolean;
  /** How many more legs are needed to reach targetLegs. */
  shortBy: number;
}

/**
 * Pool fresh PrizePicks edges across sports, keep the strongest prop per player,
 * and select the highest-EV slip up to `targetLegs` (default 5-Flex) that
 * satisfies PrizePicks' 2+ team requirement.
 */
export function selectBestFlexSlip(
  edges: CrossSportPrizePicksEdge[],
  targetLegs = 5,
): BestFlexSlipSelection {
  const sorted = [...edges].sort(
    (a, b) =>
      (a.source === "EXACT_LINE" ? 0 : 1) - (b.source === "EXACT_LINE" ? 0 : 1) ||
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

  // Enforce the 2+ teams rule: if all selected legs are from one team, swap the
  // last leg with the strongest candidate from a different team if available.
  if (selected.length >= 2 && !hasTwoTeams(selected)) {
    const firstTeam = teamIdentity(selected[0]);
    const otherTeamEdge = candidates.slice(selected.length).find((e) => teamIdentity(e) !== firstTeam);
    if (otherTeamEdge) {
      selected = [...selected.slice(0, -1), otherTeamEdge];
    }
  }

  const sportCounts: Record<string, number> = {};
  for (const e of selected) {
    sportCounts[e.sport] = (sportCounts[e.sport] ?? 0) + 1;
  }

  const economics = selected.length >= 3 ? prizePicksFlexSlipEV(selected.map((e) => e.prob)) : null;

  return {
    candidates,
    selected,
    economics,
    sportCounts,
    ready: selected.length >= targetLegs && hasTwoTeams(selected),
    shortBy: Math.max(0, targetLegs - selected.length),
  };
}
