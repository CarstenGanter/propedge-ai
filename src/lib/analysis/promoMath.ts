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
 * Compare all standard slip structures for a discounted promo square
 * (Taco Tuesday ~75–82%, Free Square ~99%, Underdog Gimme ~99%) paired with
 * sharp companion legs. Identifies the exact highest-EV structure automatically.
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
  subtitle: string;
  legs: number;
  evRaw: number;
  evProtected: number;
  dollarEvProtected: number;
  pRefundTriggered: number;
  expectedBonusCredit: number;
  pFullHit: number;
  best: boolean;
}

/**
 * Exact EV of a Flex Friday / Protected Play promo:
 * If the slip finishes with payout < stake, the net loss (stake - payout) is
 * refunded as Bonus Lineup credit, valued at `bonusConversionRate` (typically
 * 0.55–0.65 cash value when converted through +EV 5/6-Flex plays).
 */
export function evaluateProtectedPlay(input: {
  id: string;
  label: string;
  subtitle: string;
  legProbs: number[];
  payouts: Record<number, number>;
  stake: number;
  bonusConversionRate: number;
}): Omit<ProtectedPlayResult, "best"> {
  const dp = hitDistribution(input.legProbs);
  const conv = Math.max(0, Math.min(1, input.bonusConversionRate));
  const stake = Math.max(0, input.stake);

  let rawReturn = 0;
  let protectedReturn = 0;
  let pRefundTriggered = 0;
  let expectedBonusRatio = 0;

  for (let k = 0; k < dp.length; k++) {
    const mult = input.payouts[k] ?? 0;
    rawReturn += dp[k] * mult;
    if (mult < 1) {
      const refundedRatio = 1 - mult;
      pRefundTriggered += dp[k];
      expectedBonusRatio += dp[k] * refundedRatio;
      protectedReturn += dp[k] * (mult + refundedRatio * conv);
    } else {
      protectedReturn += dp[k] * mult;
    }
  }

  const evRaw = rawReturn - 1;
  const evProtected = protectedReturn - 1;
  return {
    id: input.id,
    label: input.label,
    subtitle: input.subtitle,
    legs: input.legProbs.length,
    evRaw,
    evProtected,
    dollarEvProtected: evProtected * stake,
    pRefundTriggered,
    expectedBonusCredit: expectedBonusRatio * stake,
    pFullHit: dp[input.legProbs.length],
  };
}

/**
 * Compare conservative vs high-variance Protected Play constructions on Flex Friday.
 * Because losses refund as bonus credit, higher upside multipliers (6-Flex or
 * selective +EV Demons) capture far more expected cash value than safe slips.
 */
export function compareProtectedPlayStrategies(input: {
  sharpLegProb: number;
  stake: number;
  bonusConversionRate: number;
}): ProtectedPlayResult[] {
  const p = Math.max(0.45, Math.min(0.7, input.sharpLegProb));
  const raw: Omit<ProtectedPlayResult, "best">[] = [
    evaluateProtectedPlay({
      id: "5-flex-std",
      label: "Standard 5-Flex",
      subtitle: `5 sharp legs @ ${(p * 100).toFixed(1)}% · 10× / 2× / 0.4×`,
      legProbs: Array(5).fill(p),
      payouts: PRIZEPICKS_FLEX_PAYOUTS[5],
      stake: input.stake,
      bonusConversionRate: input.bonusConversionRate,
    }),
    evaluateProtectedPlay({
      id: "6-flex-std",
      label: "Standard 6-Flex",
      subtitle: `6 sharp legs @ ${(p * 100).toFixed(1)}% · 25× / 2× / 0.4×`,
      legProbs: Array(6).fill(p),
      payouts: PRIZEPICKS_FLEX_PAYOUTS[6],
      stake: input.stake,
      bonusConversionRate: input.bonusConversionRate,
    }),
    evaluateProtectedPlay({
      id: "6-flex-1demon",
      label: "6-Flex + 1 Selective Demon",
      subtitle: `5 sharp @ ${(p * 100).toFixed(1)}% + 1 Demon @ 40% · ~35× / 2.5× / 0.4×`,
      legProbs: [p, p, p, p, p, 0.4],
      payouts: { 6: 35, 5: 2.5, 4: 0.4 },
      stake: input.stake,
      bonusConversionRate: input.bonusConversionRate,
    }),
    evaluateProtectedPlay({
      id: "6-power-upside",
      label: "6-Pick Power (Max Variance)",
      subtitle: `6 sharp legs @ ${(p * 100).toFixed(1)}% · 37.5× all-or-nothing`,
      legProbs: Array(6).fill(p),
      payouts: { 6: 37.5 },
      stake: input.stake,
      bonusConversionRate: input.bonusConversionRate,
    }),
  ];

  const maxEv = Math.max(...raw.map((r) => r.evProtected));
  return raw.map((r) => ({ ...r, best: Math.abs(r.evProtected - maxEv) < 1e-9 }));
}
