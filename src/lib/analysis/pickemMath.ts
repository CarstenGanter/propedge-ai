/**
 * Pick'em slip economics (pure, tested).
 *
 * Fixed-multiplier pick'em pays `multiplier × stake` when every leg hits and
 * nothing otherwise, so the arithmetic is short and exact:
 *
 *   break-even per leg = multiplier^(-1/legs)
 *   EV per unit staked = multiplier × P(all legs hit) − 1
 *
 * The break-even figure depends only on the multiplier, so it is exact and
 * worth trusting. The expected value additionally depends on the per-leg
 * probability, which today comes from a confidence score that is not a
 * calibrated probability — so EV is directional guidance for choosing between
 * slips, not a promised return. Each leg's ProbabilitySource carries that
 * caveat in the type rather than leaving it to a comment.
 */

/**
 * Where a leg's probability came from. This is provenance, not a claim of
 * calibration: none of these has been shown calibrated against outcomes.
 *  - EXACT_LINE_CONSENSUS: the books' own de-vigged price at a line they posted.
 *  - CURVE_TRANSLATED: the books' consensus read at a line they did not post.
 *  - MODEL_BLENDED: the probability model (player sample, possibly blended with the market).
 * Only an all-exact-line slip is exempt from the plausibility ceiling: those
 * numbers are the market's prices, not the app's estimate of an edge.
 */
export type ProbabilitySource = "EXACT_LINE_CONSENSUS" | "CURVE_TRANSLATED" | "MODEL_BLENDED";

import { bivariateNormalCdf, normalQuantile } from "./distributions";

/** "unpriceable": some leg has no usable probability, so no EV is computed at all. */
export type SlipVerdict = "positive" | "marginal" | "negative" | "unpriceable";

/** A known dependency between two legs, by index, as a latent correlation. */
export interface CorrelatedPair {
  i: number;
  j: number;
  rho: number;
}

/**
 * P(every leg hits), accounting for known dependencies between legs.
 *
 * Fixed-multiplier pick'em pays only when all legs hit, so the payoff depends
 * solely on this number — losing one leg and losing four pay the same nothing.
 * That makes positive correlation strictly good here: it raises P(all) while the
 * multiplier, priced as though the legs were independent, stays put. This is the
 * opposite of the intuition carried over from true-odds parlays, where a book
 * reprices correlated legs and the advantage disappears.
 *
 * Each leg is modelled as a latent normal crossing a threshold, so a pair with
 * correlation rho contributes Phi2(z_i, z_j, rho) instead of p_i * p_j. Pairs
 * are applied as independent multiplicative corrections to the product, which is
 * exact for a single pair and a first-order approximation beyond that — good
 * enough for the two- and three-leg slips this is used on, and deliberately
 * conservative since the rho values fed in are rounded down from measurement.
 */
export function jointHitProbability(probs: number[], pairs: CorrelatedPair[] = []): number {
  const p = probs.map((x) => Math.max(1e-9, Math.min(1 - 1e-9, x)));
  const independent = p.reduce((a, b) => a * b, 1);
  let adjusted = independent;
  for (const { i, j, rho } of pairs) {
    if (i === j || !p[i] || !p[j] || !Number.isFinite(rho) || rho === 0) continue;
    const joint = bivariateNormalCdf(normalQuantile(p[i]), normalQuantile(p[j]), rho);
    adjusted *= joint / (p[i] * p[j]);
  }
  return Math.max(0, Math.min(1, adjusted));
}

/** EV inside ±this band is too close to call given an uncalibrated probability. */
export const MARGINAL_EV_BAND = 0.02;

/**
 * Sportsbooks price player props efficiently, so a genuine per-leg edge much
 * beyond this is far more likely to be model overconfidence than a real edge.
 * Above it we mark the numbers as inflated rather than presenting a return the
 * model cannot actually support.
 */
export const PLAUSIBLE_PER_LEG_CEILING = 0.62;

export interface SlipEconomics {
  legs: number;
  multiplier: number;
  /** Hit rate each leg needs, just to break even. Exact. */
  breakEvenPerLeg: number | null;
  /** Model's estimate that every leg hits, including any known correlation. */
  modelPAll: number;
  /**
   * The per-leg rate an independent slip would need to reach `modelPAll`.
   * Directly comparable to `breakEvenPerLeg`; on a correlated slip it sits above
   * the average leg, which is exactly the benefit correlation buys.
   */
  modelPerLeg: number | null;
  /** Geometric mean of the raw leg probabilities, before any correlation uplift. */
  rawPerLeg: number | null;
  /** How much correlation raised P(all) in the EV (0 unless the multiplier is Underdog's confirmed quote). */
  correlationUplift: number;
  /** What correlation would add before Underdog's re-pricing — shown, never counted against an estimate. */
  potentialCorrelationUplift: number;
  /** Expected profit per unit staked; null when the slip is unpriceable. */
  ev: number | null;
  /** Why no EV was computed (a clipped or extrapolated leg); null when priced. */
  unpriceableReason: string | null;
  /** EV came from the win / tie / loss state space (some leg can tie). */
  pushAware: boolean;
  /** Chance of a reduced win (a tie, the rest all hit), valued at the stake back since its payout is not computed. */
  pReducedWin: number;
  verdict: SlipVerdict;
  /** How far the model's average leg sits above the break-even bar. */
  cushion: number | null;
  /** Each leg's source, in order (MODEL_BLENDED when not given). */
  probabilitySources: ProbabilitySource[];
  /** Every leg is a market price at a line the books posted. Not a calibration claim. */
  allExactLine: boolean;
  /** The per-leg estimate exceeds what prop markets plausibly allow. */
  overconfident: boolean;
}

/** Hit rate each leg must clear for an n-leg slip at this multiplier to break even. */
export function breakEvenPerLeg(multiplier: number, legs: number): number | null {
  if (!Number.isFinite(multiplier) || multiplier <= 0 || legs < 1) return null;
  return Math.pow(1 / multiplier, 1 / legs);
}

/**
 * What Underdog pays for a standard pick, observed from real entries: three
 * standard picks showed as 1.87x each and the entry as 6.5x (1.87^3 = 6.54), and
 * 1.87^2 = 3.5x is the 2-pick rung. It is the per-pick price whenever a pick's
 * own payout has not been entered.
 */
export const STANDARD_PICK_PAYOUT = 1.87;

/** A payout is usable when it is a finite number above 1; anything else means standard. */
function price(payout: number | null | undefined): number {
  return isEnteredPayout(payout) ? payout : STANDARD_PICK_PAYOUT;
}

/**
 * The multiplier an entry pays: the product of each pick's own payout.
 *
 * Underdog prices every pick individually — below the standard 1.87x on a side
 * it judges likely, above it on an unlikely one — and the entry pays their
 * product. Observed on 2026-09-27: 1.87 x 1.87 x 1.87 showed as 6.5x across
 * different games, while same-game entries came in slightly under the product
 * (5.69 -> 5.61x, 4.72 -> 4.41x). So for a same-game slip this is an upper
 * bound, and the total the app shows should be preferred.
 */
export function entryMultiplier(payouts: (number | null | undefined)[]): number {
  return payouts.reduce<number>((acc, m) => acc * price(m), 1);
}

/**
 * The one source for entry multipliers and per-leg break-evens: the board,
 * slips, Analytics and research:weekly all read these.
 *
 * What an Underdog entry of standard picks pays, by leg count: 1.87^n, rounded
 * as the app shows it. The 2- and 3-leg rungs are confirmed from real entries
 * (3.5x, 6.5x); 4 and 5 follow the same rule but have not been seen yet. An
 * entry with its picks' own payouts entered is priced from those instead.
 */
export const PICKEM_MULTIPLIERS: Record<number, number> = Object.fromEntries(
  [2, 3, 4, 5].map((n) => [n, Math.round(STANDARD_PICK_PAYOUT ** n * 10) / 10]),
);

/**
 * PrizePicks pays the same multiplier whichever side you pick, so its per-leg
 * bar is fixed by the entry size.
 *  - 5-pick Power Play (20x for 5/5): 20^(-1/5) ≈ 54.93% a leg.
 *  - 5-pick Flex Play (10x for 5/5, 2x for 4/5, 0.4x for 3/5): exact binomial
 *    break-even root of 10p^5 + 10p^4(1-p) + 4p^3(1-p)^2 = 1 → 54.2525% a leg.
 */
export const PRIZEPICKS_POWER_PLAY = { legs: 5, multiplier: 20 } as const;
export const PRIZEPICKS_LEG_BAR = breakEvenPerLeg(PRIZEPICKS_POWER_PLAY.multiplier, PRIZEPICKS_POWER_PLAY.legs)!;
export const PRIZEPICKS_FIVE_FLEX_BAR = 0.5425253777362739;
/** PrizePicks 6-Pick Flex (25x / 2x / 0.4x): exact equal-leg break-even (54.21%). */
export const PRIZEPICKS_SIX_FLEX_BAR = 0.5420596997070077;
/** Underdog 6-Pick Insured/Flex (25x / 2.6x / 0.25x, all standard 1.0x legs): lowest standard break-even (53.82%). */
export const UNDERDOG_SIX_FLEX_BAR = 0.5382014480013766;
/** PrizePicks / Underdog 3-Pick Power/Standard upgraded to 6x (55.03% per leg). */
export const PRIZEPICKS_THREE_POWER_BAR = breakEvenPerLeg(6, 3)!;

/** Underdog Flex/Insured payout multipliers (all standard 1.0x legs). */
export const UNDERDOG_FLEX_PAYOUTS: Record<number, Record<number, number>> = {
  6: { 6: 25, 5: 2.6, 4: 0.25 },
  5: { 5: 10, 4: 2.5 },
  4: { 4: 6, 3: 1.5 },
  3: { 3: 3, 2: 1 },
  2: { 2: 3 },
};

/**
 * The hit rate a pick needs to be worth its place: one over its payout. A pick
 * paying 1.71x needs 58.5%; a standard 1.87x pick 53.5%; a 1.55x favourite
 * 64.5%. Because the entry pays the product, this holds whatever the slip size —
 * each leg has to earn its own price.
 */
export function pickBreakEven(payout: number | null | undefined): number {
  return 1 / price(payout);
}

/**
 * A pick's contribution to the entry's expected value: its probability times its
 * payout. Above 1 the pick adds value to any slip it joins; below 1 it drags
 * every slip down, however likely it is to hit.
 */
export function pickValue(probability: number, payout: number | null | undefined): number {
  return probability * price(payout);
}

export function slipEconomics(
  multiplier: number,
  legProbabilities: number[],
  opts?: {
    /** Per leg, in order. Missing legs count as MODEL_BLENDED. */
    legSources?: ProbabilitySource[];
    /**
     * True only when the multiplier is the total Underdog showed for these legs
     * (PLATFORM_CONFIRMED). Underdog re-prices correlated picks — down for
     * positive correlation — so the uplift from correlatedPairs is counted
     * only against its actual quote. Against an estimated multiplier (the
     * product of pick payouts) the uplift would be counted while Underdog's
     * haircut is not: it is reported as potentialCorrelationUplift instead.
     */
    correlationPriced?: boolean;
    correlatedPairs?: CorrelatedPair[];
    /**
     * Per leg, in the same order: whether its probability is usable. A leg
     * whose model probability sits on the 0.33–0.70 clip, or whose books'
     * number is extrapolated beyond the lines they posted, is not a price —
     * the clip floor turned a 16% longshot (Herbert, 2026-11-15) into 33%,
     * and at 24.75x that read as +190% EV.
     */
    legPricing?: { clipped?: boolean; priced?: boolean | null }[];
    /**
     * Per leg: the chance of a tie at a whole-number line (a void). When any
     * is above zero, EV comes from slipStateEv over win / tie / loss instead
     * of multiplier x P(all); legProbabilities are then P(win | graded).
     */
    legPush?: number[];
  },
): SlipEconomics {
  const unpriced = (opts?.legPricing ?? []).map((l, i) =>
    l.clipped ? `leg ${i + 1}'s probability is on the clip` : l.priced === false ? `leg ${i + 1} is beyond the lines the books posted` : null,
  ).filter((x): x is string => x != null);
  const legs = legProbabilities.length;
  const clamped = legProbabilities.map((p) => Math.max(0, Math.min(1, p)));
  const pairs = opts?.correlatedPairs ?? [];
  const independentPAll = clamped.reduce((a, b) => a * b, 1);
  const jointPAll = pairs.length > 0 ? jointHitProbability(clamped, pairs) : independentPAll;
  const modelPAll = opts?.correlationPriced ? jointPAll : independentPAll;
  const be = breakEvenPerLeg(multiplier, legs);
  const valid = Number.isFinite(multiplier) && multiplier > 0 && legs > 0;
  const sources: ProbabilitySource[] = legProbabilities.map((_, i) => opts?.legSources?.[i] ?? "MODEL_BLENDED");
  const allExactLine = sources.length > 0 && sources.every((s) => s === "EXACT_LINE_CONSENSUS");
  const unpriceable = unpriced.length > 0;
  const pushes = opts?.legPush ?? [];
  const pushAware = pushes.some((x) => x > 1e-9);
  const state = pushAware
    ? slipStateEv(multiplier, clamped.map((p, i) => ({ pWin: p * (1 - (pushes[i] ?? 0)), pPush: pushes[i] ?? 0 })))
    : null;
  const ev = unpriceable ? null : !valid ? -1 : state ? state.ev : multiplier * modelPAll - 1;
  const modelPerLeg = legs > 0 ? Math.pow(modelPAll, 1 / legs) : null;
  const rawPerLeg = legs > 0 ? Math.pow(independentPAll, 1 / legs) : null;
  return {
    legs,
    multiplier,
    breakEvenPerLeg: be,
    modelPAll,
    modelPerLeg,
    rawPerLeg,
    correlationUplift: independentPAll > 0 ? modelPAll / independentPAll - 1 : 0,
    potentialCorrelationUplift: independentPAll > 0 ? jointPAll / independentPAll - 1 : 0,
    ev,
    unpriceableReason: unpriceable ? unpriced.join("; ") : null,
    pushAware,
    pReducedWin: state ? state.pReducedWin : 0,
    verdict: ev == null ? "unpriceable" : ev > MARGINAL_EV_BAND ? "positive" : ev < -MARGINAL_EV_BAND ? "negative" : "marginal",
    cushion: modelPerLeg != null && be != null ? modelPerLeg - be : null,
    probabilitySources: sources,
    allExactLine,
    // Judged on the raw legs: correlation lifting P(all) is a real structural
    // gain, not the model claiming an implausible edge on any single prop. A
    // curve translation or the model is held to the ceiling; only the books'
    // own exact-line prices are not.
    overconfident: !allExactLine && rawPerLeg != null && rawPerLeg > PLAUSIBLE_PER_LEG_CEILING,
  };
}

export interface SizeEfficiency {
  size: number;
  multiplier: number;
  breakEvenPerLeg: number;
  /**
   * Another available size whose per-leg bar is strictly lower. A size with a
   * dominating alternative asks for a better hit rate just to break even, so
   * there is no per-leg rate at which it turns a profit and the other does not.
   */
  dominatedBy: number | null;
}

/**
 * Rank the available slip sizes by the hit rate each demands per leg.
 *
 * A fixed-multiplier ladder need not rise smoothly with leg count, so the bar
 * is not monotonic and the cheapest size is not always the smallest. (Underdog
 * now prices each pick and pays the product, so its standard rungs in
 * PICKEM_MULTIPLIERS ask about the same ~53.5% a leg at every size; a flat
 * ladder such as an older 6x/10x/20x one made the 4-leg tier the worst size on
 * the board despite sitting between two better ones.) Derived from the
 * multipliers passed in, so a boosted or changed payout re-ranks the sizes
 * instead of leaving a stale rule of thumb in place.
 */
export function compareSlipSizes(multipliers: Record<number, number>): SizeEfficiency[] {
  const rows = Object.entries(multipliers)
    .map(([size, multiplier]) => ({ size: Number(size), multiplier }))
    .filter((r) => Number.isFinite(r.size) && r.size >= 2 && Number.isFinite(r.multiplier) && r.multiplier > 0)
    .map((r) => ({ ...r, breakEvenPerLeg: breakEvenPerLeg(r.multiplier, r.size)! }))
    .sort((a, b) => a.size - b.size);

  return rows.map((r) => {
    // Ties don't count as domination: an equal bar is not a reason to switch.
    const better = rows
      .filter((o) => o.size !== r.size && o.breakEvenPerLeg < r.breakEvenPerLeg - 1e-9)
      .sort((a, b) => a.breakEvenPerLeg - b.breakEvenPerLeg)[0];
    return { ...r, dominatedBy: better?.size ?? null };
  });
}

/**
 * Probability the added leg must clear for a slip to be worth extending from
 * `fromLegs` to `toLegs`. On a flat ladder (e.g. 6x → 10x → 20x) the fourth
 * leg needs 60% while the fifth needs only 50%, which is why slip size should
 * be chosen from the actual multipliers rather than by habit.
 */
export function marginalLegRequirement(
  fromMultiplier: number,
  toMultiplier: number,
): number | null {
  if (!Number.isFinite(fromMultiplier) || !Number.isFinite(toMultiplier)) return null;
  if (fromMultiplier <= 0 || toMultiplier <= 0) return null;
  return fromMultiplier / toMultiplier;
}

/**
 * How much a pick's expected value has to clear break-even before it counts as
 * an edge. Prices are estimates — the consensus itself carries a point or two
 * of error — so a pick at exactly 1.00 is a coin flip on whether it is +EV at
 * all. Buchdahl's forward-tested market-based method only bets above 102%.
 */
export const VALUE_MARGIN = 1.02;

export type ValueVerdict = "edge" | "break-even" | "negative";

/** Classify books' probability x payout against the margin. */
export function valueVerdict(value: number): ValueVerdict {
  if (value >= VALUE_MARGIN) return "edge";
  if (value >= 1) return "break-even";
  return "negative";
}

/**
 * Whether Underdog's payout for the pick was entered. Payouts are absolute per
 * pick (1.87 standard; real favourites have paid 1.08-1.48), so one must be
 * above 1: a pick paying 1.0x or less can't win money, and the 1.0 entered on
 * 2026-10-29 was a relative "1.0x" typed into the absolute field.
 */
export function isEnteredPayout(payout: number | null | undefined): payout is number {
  return payout != null && Number.isFinite(payout) && payout > 1;
}

export type BoardVerdict = ValueVerdict | "unpriced" | "thin";

export type LineRelation = "softer" | "same" | "tougher";

/** The pick'em line against the books' line, for the side being played: an Over is softer on a lower line. */
export function lineRelation(direction: "OVER" | "UNDER", venueLine: number, booksLine: number): LineRelation {
  if (venueLine === booksLine) return "same";
  const easierForOver = venueLine < booksLine;
  return (direction === "OVER") === easierForOver ? "softer" : "tougher";
}

/** Why a curve-priced pick stops at candidate (boardTier). */
export const CURVE_PRICE_LABEL = "Curve-interpolated price (not 3-book exact line)";

export interface BoardTier {
  /** playable: priced and +EV. candidate: worth entering a payout for. pass: no edge. */
  tier: "playable" | "candidate" | "pass";
  reason: string;
  /** For a pass: a fixed label, for counting passes by cause. */
  passWhy?: string;
}

/**
 * The v2.0.0 board's three tiers (decided 2026-11-20). Pass on a thin price or
 * with no Underdog line to judge. Playable only when boardVerdict calls an edge
 * at the entered payout — the price decides, even on a line tougher than the
 * books' (a boosted payout can pay for it). Before a payout is entered, a pick
 * is a candidate when its line is no tougher than the books' (tougher lines hit
 * 38%) and the books already clear the standard pick's break-even (1/1.87 =
 * 53.5%); typing the payout then makes it playable or a pass, and a nerfed
 * payout raises the bar.
 *
 * Playable needs the books' own price at the line played (source EXACT_LINE,
 * which `reliable` then requires to be three agreeing groups). A curve read
 * between posted lines is at most a candidate, labelled CURVE_PRICE_LABEL: on
 * 347 settled NFL props it scored −0.0014 skill against a coin flip with a 0.30
 * calibration slope, where three-group exact lines scored +0.0066 and 1.09
 * (diagnostic of 2026-11-30). No read at all (source null: every quote past the
 * decision-time cap, or no books' snapshot) is a pass, whatever price was stored
 * when the pick was scored.
 */
export function boardTier(p: {
  books: number | null;
  payout: number | null | undefined;
  reliable?: boolean | null;
  priced?: boolean | null;
  /**
   * How the books' number was read at the line played, at the decision time:
   * their posted price, the curve between posted lines, or null for no current read.
   */
  source: "EXACT_LINE" | "CURVE" | null;
  direction: "OVER" | "UNDER";
  underdogLine: number | null;
  booksLine: number | null;
}): BoardTier {
  const pass = (passWhy: string, reason = passWhy): BoardTier => ({ tier: "pass", reason, passWhy });
  if (p.books == null) return pass("no books' price");
  if (p.underdogLine == null || p.booksLine == null) return pass("no Underdog line to judge");
  if (p.reliable === false || p.priced === false) return pass("thin price (too few books, or beyond the lines they posted)");
  if (p.source == null) return pass("no current books' price at this line");
  const curve = p.source === "CURVE";
  const verdict = boardVerdict(p);
  const value = `books ${(p.books * 100).toFixed(1)}% × ${p.payout}x = ${(p.books * p.payout!).toFixed(3)}`;
  if (verdict === "edge") {
    return curve ? { tier: "candidate", reason: `${CURVE_PRICE_LABEL}: ${value}, never Playable` } : { tier: "playable", reason: `+EV: ${value}` };
  }
  if (verdict === "unpriced") {
    if (lineRelation(p.direction, p.underdogLine, p.booksLine) === "tougher") return pass("Underdog's line is tougher than the books'");
    const bar = pickBreakEven(null);
    return p.books >= bar
      ? {
          tier: "candidate",
          reason: `${curve ? `${CURVE_PRICE_LABEL}; ` : ""}enter Underdog's payout: books ${(p.books * 100).toFixed(1)}% vs ${(bar * 100).toFixed(1)}% standard break-even`,
        }
      : pass("books below the standard break-even", `books ${(p.books * 100).toFixed(1)}% is below the ${(bar * 100).toFixed(1)}% standard break-even`);
  }
  return pass("no edge at the entered payout", `no edge at ${p.payout}x: value ${(p.books * p.payout!).toFixed(3)} is below ${VALUE_MARGIN.toFixed(2)}`);
}

/**
 * Board order: playable picks first, by expected value at the entered payout
 * (books × payout − 1); then candidates, by the books' edge over the standard
 * pick's break-even; then passes. Higher ranks first.
 */
export function boardRank(t: BoardTier, books: number | null, payout: number | null | undefined): [number, number] {
  const order = t.tier === "playable" ? 2 : t.tier === "candidate" ? 1 : 0;
  if (books == null) return [order, -Infinity];
  const edge = t.tier === "playable" && isEnteredPayout(payout) ? books * payout - 1 : books - pickBreakEven(null);
  return [order, edge];
}

/**
 * The board's call on one pick — the value rule behind green on the board, in
 * Analytics and in research:weekly. It does not see how the price was read:
 * the board's tier (boardTier) and colour also stop a curve read short of
 * green, while the research reports, which pass no source, still count one. Unpriced when Underdog's payout wasn't
 * entered: a blank is not the standard 1.87x (decided 2026-10-27 — all 36
 * graded "green" picks were green only on that default, and Underdog pays less
 * on many of those sides). Thin when fewer than three independent books priced
 * it or the Underdog line is beyond any line they posted. Null with no books'
 * price at all.
 */
export function boardVerdict(p: {
  books: number | null;
  payout: number | null | undefined;
  reliable?: boolean | null;
  priced?: boolean | null;
}): BoardVerdict | null {
  if (p.books == null) return null;
  if (!isEnteredPayout(p.payout)) return "unpriced";
  if (p.reliable === false || p.priced === false) return "thin";
  return valueVerdict(p.books * p.payout);
}

/**
 * Quarter-Kelly stake for an all-or-nothing entry, as a fraction of bankroll.
 * Full Kelly is f = (b·p − q) / b with b = multiplier − 1; a quarter of it
 * keeps most of the growth while surviving the fact that p is an estimate.
 * Zero when the entry has no edge.
 */
export function quarterKelly(multiplier: number, pAll: number): number {
  const b = multiplier - 1;
  if (!(b > 0) || !(pAll > 0 && pAll < 1)) return 0;
  const f = (b * pAll - (1 - pAll)) / b;
  return f > 0 ? f / 4 : 0;
}

/**
 * Slip EV over every win / tie / loss combination of its legs (independent),
 * under Underdog's verified rules: a tie removes the leg; fewer than 2 legs
 * left refunds; a loss among the rest loses; all hit with none removed pays
 * the multiplier. All hit after a removal pays a reduced tier this does not
 * compute (it waits for the payout Underdog shows): that mass is reported as
 * pReducedWin and valued at the stake returned, so `ev` is exact only when
 * pReducedWin is 0. With no ties possible it equals multiplier x P(all) - 1.
 */
export function slipStateEv(
  multiplier: number,
  legs: { pWin: number; pPush: number }[],
): { ev: number; pAllWin: number; pRefund: number; pReducedWin: number; pLoss: number; exact: boolean } {
  let pAllWin = 0;
  let pRefund = 0;
  let pReducedWin = 0;
  let pLoss = 0;
  const walk = (i: number, p: number, active: number, lost: boolean, removed: number) => {
    if (p === 0) return;
    if (i === legs.length) {
      if (active < 2) pRefund += p;
      else if (lost) pLoss += p;
      else if (removed === 0) pAllWin += p;
      else pReducedWin += p;
      return;
    }
    const { pWin, pPush } = legs[i];
    const pL = Math.max(0, 1 - pWin - pPush);
    walk(i + 1, p * pWin, active + 1, lost, removed);
    walk(i + 1, p * pPush, active, lost, removed + 1);
    walk(i + 1, p * pL, active + 1, true, removed);
  };
  walk(0, 1, 0, false, 0);
  const ev = pAllWin * (multiplier - 1) + pLoss * -1 + (pRefund + pReducedWin) * 0;
  return { ev, pAllWin, pRefund, pReducedWin, pLoss, exact: pReducedWin < 1e-12 };
}
