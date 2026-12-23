import { PRIZEPICKS_FLEX_PAYOUTS } from "@/lib/settlement";
import { UNDERDOG_FLEX_PAYOUTS } from "@/lib/analysis/pickemMath";

export interface PromoSlipOption {
  id: string;
  label: string;
  legs: number;
  payoutSummary: string;
  ev: number;
  dollarEv: number;
  pAnyCash: number;
  pProfit: number;
  pFullHit: number;
  best: boolean;
}

/**
 * How often More has hit at a line cut by about 25%, across 2,532 graded
 * reliable-consensus props of ours (nearly all NBA; read 2026-12-22): 68.8%,
 * where our curve said 70.5%. PrizePicks' own Taco examples are cuts of that size.
 */
export const TACO_TYPICAL_WIN_PROB = 0.69;

/** Exact Poisson-binomial DP: dp[k] = probability of exactly k hits out of `probs`. */
function hitDistribution(probs: number[]): number[] {
  let dp = [1];
  for (const raw of probs) {
    const p = Math.max(1e-6, Math.min(1 - 1e-6, raw));
    const next = new Array<number>(dp.length + 1).fill(0);
    for (let k = 0; k < dp.length; k++) {
      next[k] += dp[k] * (1 - p);
      next[k + 1] += dp[k] * p;
    }
    dp = next;
  }
  return dp;
}

function evalStructure(
  id: string,
  label: string,
  payoutSummary: string,
  probs: number[],
  payouts: Record<number, number>,
  stake: number,
): Omit<PromoSlipOption, "best"> {
  const dp = hitDistribution(probs);
  let expectedReturn = 0;
  let pAnyCash = 0;
  let pProfit = 0;
  for (let k = 0; k < dp.length; k++) {
    const mult = payouts[k] ?? 0;
    expectedReturn += dp[k] * mult;
    if (mult > 0) pAnyCash += dp[k];
    if (mult > 1) pProfit += dp[k];
  }
  const ev = expectedReturn - 1;
  return {
    id,
    label,
    legs: probs.length,
    payoutSummary,
    ev,
    dollarEv: ev * stake,
    pAnyCash,
    pProfit,
    pFullHit: dp[probs.length],
  };
}

/**
 * Compare all standard slip structures for a discounted promo square (a Taco,
 * or a free square) paired with companion legs, and mark the highest-EV one.
 */
export function compareTacoPairings(input: {
  promoWinProb: number;
  companionWinProb: number;
  /** Optional explicit companion leg win probs (overrides companionWinProb for legs 2..6). */
  companionProbs?: number[];
  stake: number;
  platform?: "prizepicks" | "underdog";
}): PromoSlipOption[] {
  const stake = Math.max(0, input.stake);
  const platform = input.platform ?? "prizepicks";
  const flexTable = platform === "underdog" ? UNDERDOG_FLEX_PAYOUTS : PRIZEPICKS_FLEX_PAYOUTS;

  const legProbs = (n: number): number[] => {
    const out = [input.promoWinProb];
    for (let i = 0; i < n - 1; i++) {
      out.push(input.companionProbs?.[i] ?? input.companionWinProb);
    }
    return out;
  };

  const raw: Omit<PromoSlipOption, "best">[] = [
    evalStructure("2-power", "2-Pick Power", "3× all-hit", legProbs(2), { 2: 3 }, stake),
    evalStructure("3-power", "3-Pick Power", "6× all-hit", legProbs(3), { 3: 6 }, stake),
    evalStructure(
      "4-flex",
      "4-Pick Flex",
      "6× / 1.5×",
      legProbs(4),
      flexTable[4],
      stake,
    ),
    evalStructure(
      "5-flex",
      platform === "underdog" ? "5-Pick Insured" : "5-Pick Flex",
      platform === "underdog" ? "10× / 2.5×" : "10× / 2× / 0.4×",
      legProbs(5),
      flexTable[5],
      stake,
    ),
    evalStructure(
      "6-flex",
      platform === "underdog" ? "6-Pick Insured" : "6-Pick Flex",
      platform === "underdog" ? "25× / 2.6× / 0.25×" : "25× / 2× / 0.4×",
      legProbs(6),
      flexTable[6],
      stake,
    ),
  ];

  const maxEv = Math.max(...raw.map((r) => r.ev));
  return raw.map((r) => ({ ...r, best: Math.abs(r.ev - maxEv) < 1e-9 }));
}

export interface ProtectedPlayResult {
  id: string;
  label: string;
  payoutSummary: string;
  legs: number;
  evRaw: number;
  evProtected: number;
  dollarEvProtected: number;
  pRefundTriggered: number;
  expectedBonusCredit: number;
  pFullHit: number;
  /** The per-leg hit rate at which the protected slip breaks even. */
  breakEvenLeg: number;
  best: boolean;
}

/**
 * What $1 of Bonus Lineup is worth when played on a 3-Pick Power (6x): the
 * entry amount is taken back out of a win, so $1 returns $5 or nothing
 * (prizepicks.com/promos/bonus-lineups, read 2026-12-22). At 50% legs, 62.5c.
 */
export function bonusLineupValue(legProb: number): number {
  return 5 * legProb ** 3;
}

/**
 * EV of one Protected Play (Flex Friday). A slip that pays back less than its
 * entry returns the difference as a Bonus Lineup, so a 0.4x finish returns
 * 0.6x of the entry (prizepicks.com/promos/protected-plays, read 2026-12-22).
 */
export function evaluateProtectedPlay(input: {
  legProbs: number[];
  payouts: Record<number, number>;
  /** Cash value of $1 of Bonus Lineup, 0..1. */
  bonusValue: number;
}): { evRaw: number; evProtected: number; pRefundTriggered: number; bonusPerDollar: number; pFullHit: number } {
  const dp = hitDistribution(input.legProbs);
  let evRaw = -1;
  let pRefundTriggered = 0;
  let bonusPerDollar = 0;
  for (let k = 0; k < dp.length; k++) {
    const mult = input.payouts[k] ?? 0;
    evRaw += dp[k] * mult;
    if (mult < 1) {
      pRefundTriggered += dp[k];
      bonusPerDollar += dp[k] * (1 - mult);
    }
  }
  return { evRaw, evProtected: evRaw + bonusPerDollar * input.bonusValue, pRefundTriggered, bonusPerDollar, pFullHit: dp[input.legProbs.length] };
}

/**
 * Compare the slips Flex Friday's Protected Play can be used on. The promo is
 * Flex Plays only (prizepicks.com/promos/flex-friday), so no Power Play here.
 * The bonus is valued with the same leg quality as the slip itself.
 */
export function compareProtectedPlayStrategies(input: { legProb: number; stake: number }): ProtectedPlayResult[] {
  const at = (legs: number, p: number) =>
    evaluateProtectedPlay({ legProbs: Array(legs).fill(p), payouts: PRIZEPICKS_FLEX_PAYOUTS[legs], bonusValue: bonusLineupValue(p) });
  const raw = [3, 4, 5, 6].map((legs) => {
    const r = at(legs, input.legProb);
    let lo = 0.3;
    let hi = 0.7;
    for (let i = 0; i < 40; i++) {
      const mid = (lo + hi) / 2;
      if (at(legs, mid).evProtected < 0) lo = mid;
      else hi = mid;
    }
    const tiers = Object.entries(PRIZEPICKS_FLEX_PAYOUTS[legs]).sort(([a], [b]) => Number(b) - Number(a));
    return {
      id: `${legs}-flex`,
      label: `${legs}-Pick Flex`,
      payoutSummary: tiers.map(([, m]) => `${m}×`).join(" / "),
      legs,
      evRaw: r.evRaw,
      evProtected: r.evProtected,
      dollarEvProtected: r.evProtected * input.stake,
      pRefundTriggered: r.pRefundTriggered,
      expectedBonusCredit: r.bonusPerDollar * input.stake,
      pFullHit: r.pFullHit,
      breakEvenLeg: hi,
    };
  });
  const maxEv = Math.max(...raw.map((r) => r.evProtected));
  return raw.map((r) => ({ ...r, best: r.evProtected === maxEv }));
}
