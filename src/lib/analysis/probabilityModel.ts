import type { Direction, ResearchBundle, ScorablePropInput } from "@/types";
import { mean as avg, stdDev } from "./stats";
import { gammaCdf, negBinomialCdf, studentTCdf } from "./distributions";

/**
 * Estimate P(stat beats the line) directly, instead of blending 0-100 "lean"
 * scores and hoping the result reads like a percentage.
 *
 * Three stages:
 *  1. a projection, shrinking the player's own average toward the number the
 *     market implies — the market is the strongest prior available, and a
 *     4-game sample is noisy;
 *  2. a dispersion estimate, shrunk toward a per-prop-type prior because a
 *     standard deviation from 4 games has ~40% relative error on its own;
 *  3. the tail probability, from a count distribution for counting props and a
 *     Student-t for yardage, which keeps early-season samples honest.
 *
 * The output is a probability, so the two sides of a prop necessarily sum to 1
 * and it can be fed to Brier/log-loss and to parlay maths without pretending.
 */

/** Counting props use a discrete distribution (exact whole-number push math); everything else is continuous. */
export const COUNT_PROPS = new Set([
  // NFL count props
  "Receptions",
  "Pass TDs",
  "Completions",
  "Pass Attempts",
  "Rush Attempts",
  // NBA / basketball discrete count props (supports PrizePicks/Underdog whole-number pushes)
  "Points",
  "Rebounds",
  "Assists",
  "Pts+Reb+Ast",
  "3-Pointers Made",
  "Steals+Blocks",
  // NHL discrete count props (exact whole-number push math on e.g. 2 Shots on Goal)
  "Shots on Goal",
  "Goals",
  "Saves",
  "Blocked Shots",
  // MLB & Soccer discrete count props
  "Total Bases",
  "Hits",
  "Strikeouts",
  "RBIs",
  "Runs",
  "Hits+Runs+RBIs",
  "Shots",
  "Shots on Target",
  "Goals + Assists",
]);

/**
 * Typical coefficient of variation per prop type, used to shrink a noisy sample
 * standard deviation toward a structural prior.
 *
 * These are measured, not assumed. Source: nflverse weekly player stats,
 * 2022-2024 regular season, residual of each game against the player's own
 * trailing-6-game average, restricted to players with a baseline big enough to
 * carry a real prop line. A residual taken against a 6-game average inherits
 * that average's own estimation error, inflating the spread by sqrt(7/6) ≈ 1.08,
 * so the measured figures are divided by that before use.
 *
 *   prop              n     mean   measured CV   used here   previously
 *   Receiving Yards   4013   54.3      0.66         0.61        0.55
 *   Rushing Yards     1868   58.8      0.61         0.57        0.55
 *   Passing Yards     1321  229.8      0.36         0.33        0.55
 *   Rush+Rec Yards    1939   75.6      0.54         0.50        0.50
 *   Receptions        3506    4.6      0.53         0.49        0.45
 *   Pass TDs          1081    1.6      0.74         0.69        0.45
 *   Completions       1264   21.1      0.32         0.30        0.45
 *   Pass Attempts     1216   32.6      0.30         0.28        0.45
 *   Rush Attempts     1762   13.7      0.43         0.40        0.45
 *
 * The single "all yardage is 0.55" bucket this replaces was wrong in both
 * directions at once: it understated how erratic receiving and rushing yards
 * are, and badly overstated the spread of passing volume, which is the steadiest
 * stat on the board. Understating dispersion inflates confidence; overstating it
 * buries real edges at 50%.
 */
const CV_PRIOR: Record<string, number> = {
  "Receiving Yards": 0.61,
  "Rushing Yards": 0.57,
  "Passing Yards": 0.33,
  "Rush+Rec Yards": 0.5,
  Receptions: 0.49,
  "Pass TDs": 0.69,
  Completions: 0.3,
  "Pass Attempts": 0.28,
  "Rush Attempts": 0.4,
};

/** Fallbacks for prop types outside the measured table (other sports). */
export function cvPrior(propType: string): number {
  const measured = CV_PRIOR[propType];
  if (measured != null) return measured;
  if (COUNT_PROPS.has(propType)) return 0.45;
  return 0.55;
}

/**
 * Spread of a player's true per-game mean *around the market's estimate*, as a
 * fraction of the line. Small on purpose: a de-vigged consensus of several
 * books is a far better forecast than a 15-game sample, and our own line data
 * shows the pick'em site matching those books ~88% of the time. This makes the
 * market the anchor and the player's form a modest correction, rather than the
 * other way round.
 */
const TAU_FRACTION = 0.05;

/**
 * Sportsbooks price props well. Anything outside this band is far more likely
 * to be model error than a real edge, so we refuse to claim it.
 */
export const MIN_PROB = 0.33;
export const MAX_PROB = 0.7;

export interface ProbabilityEstimate {
  /** P(the pick's side wins), already clipped to a defensible band. */
  probability: number;
  /** The same before the clip. */
  rawProbability: number;
  projection: number;
  sigma: number;
  /** Games behind the estimate. */
  games: number;
  /** True when the market anchored the projection. */
  usedMarket: boolean;
  clipped: boolean;
  /**
   * What the books imply for this side at the line actually being played —
   * the market mean read at that line. Null when no market price was available.
   */
  marketProbability: number | null;
  note: string;
}

export interface ProbabilityInputs {
  line: number;
  direction: Direction;
  propType: string;
  games: number[];
  /** De-vigged market probability of the OVER, at `marketLine`. */
  marketProbOver?: number | null;
  marketLine?: number | null;
  /** Bounded multiplicative adjustments to the projection, e.g. +0.04 for a soft matchup. */
  adjustments?: number[];
  /**
   * Market-first (v2.0.0): a reliable consensus — three or more independent
   * book groups, read within the lines they posted — priced at the played
   * line is the probability, with no weight on the player's own sample or the
   * context adjustments (k = 1). Those stay as evidence on the pick; they set
   * the estimate only when no reliable consensus exists. Live v1.7.0 blended
   * them in and scored −0.16% vs the market on 1,327 props (2026-11-20).
   */
  marketFirst?: boolean;
}

/** Total adjustment is capped so context can sharpen a projection, never invent one. */
export const MAX_TOTAL_ADJUSTMENT = 0.15;

/** P(stat > line) for a given mean and spread, in the family the prop needs. */
/**
 * Right-skewed shape for yardage: a gamma on (Y + shift), moment-matched to
 * the mean and a spread widened by `scale`. Chosen by walk-forward test on
 * nflverse weekly data (fit 2022-23, scored untouched on 2024-25, each game
 * predicted from the previous six only — src/jobs/research/validateYardageDist.ts).
 * The symmetric Student-t it replaces put only 38.7% (receiving), 40.2%
 * (rushing) and 41.1% (rush+rec) of outcomes above its median — i.e. it
 * systematically overrated Overs near the line. Gamma: 50.1%, 48.6%, 48.1%,
 * with lower CRPS and binary log-loss (0.686 -> 0.661 receiving). Passing yards
 * is not right-skewed (gamma 53.4%, no better) and keeps the t.
 */
export const YARDAGE_SHAPE: Record<string, { shift: number; scale: number }> = {
  "Receiving Yards": { shift: 5, scale: 1.3 },
  "Rushing Yards": { shift: 10, scale: 1.2 },
  "Rush+Rec Yards": { shift: 10, scale: 1.2 },
};

export function tailProbability(
  line: number,
  projection: number,
  sigma: number,
  propType: string,
  df: number,
): number {
  if (COUNT_PROPS.has(propType)) {
    const variance = Math.max(sigma * sigma, projection);
    return 1 - negBinomialCdf(Math.floor(line), projection, variance);
  }
  const shape = YARDAGE_SHAPE[propType];
  if (shape) {
    const m = Math.max(projection + shape.shift, 1e-6);
    const sd = Math.max(sigma * shape.scale, 1e-6);
    return 1 - gammaCdf(line + shape.shift, (m * m) / (sd * sd), (sd * sd) / m);
  }
  return 1 - studentTCdf((line - projection) / sigma, Math.max(1, df));
}

/**
 * The mean that would reproduce the market's own over-probability at the
 * market's line, under the same distribution we use for the tail. Solving it
 * this way (rather than inverting a normal) means that when the pick'em line
 * equals the book's line and nothing else fires, our probability *is* the
 * market's — and any departure is something we can point at.
 */
export function solveProjectionForMarket(
  marketLine: number,
  probOver: number,
  sigma: number,
  propType: string,
  df: number,
): number {
  let lo = 0;
  let hi = Math.max(marketLine * 3, marketLine + 10 * sigma, 10);
  // The tail is increasing in the mean, so bisection is safe.
  for (let i = 0; i < 60; i++) {
    const mid = (lo + hi) / 2;
    if (tailProbability(marketLine, mid, sigma, propType, df) < probOver) lo = mid;
    else hi = mid;
  }
  return (lo + hi) / 2;
}

export function estimateProbability(input: ProbabilityInputs): ProbabilityEstimate | null {
  const games = input.games.filter((g) => Number.isFinite(g));
  const n = games.length;
  const line = input.line;
  const marketLine = input.marketLine ?? line;
  const pOver = input.marketProbOver;
  const hasMarket = pOver != null && pOver > 0.01 && pOver < 0.99 && Number.isFinite(marketLine);
  // Market-first needs no game log: the books' price at the played line is the answer.
  const marketFirst = !!input.marketFirst && hasMarket;
  if ((n === 0 && !marketFirst) || !Number.isFinite(line) || line <= 0) return null;

  const sampleMean = n > 0 ? avg(games) : line;
  const sampleSd = n >= 2 ? stdDev(games) : 0;

  // --- dispersion: shrink the sample sd toward a structural prior ---
  const priorSd = cvPrior(input.propType) * Math.max(sampleMean, line);
  // A sd from n games has relative error ~1/sqrt(2(n-1)); weight accordingly.
  const wSd = n >= 2 ? (n - 1) / (n - 1 + 4) : 0;
  const sigma = Math.max(1e-6, Math.sqrt(wSd * sampleSd * sampleSd + (1 - wSd) * priorSd * priorSd));

  // --- projection: anchor on the market, correct with the player's own form ---
  const df = Math.max(1, n - 1);
  // --- context adjustments, bounded ---
  const rawAdj = (input.adjustments ?? []).reduce((a, b) => a + b, 0);
  const adj = Math.max(-MAX_TOTAL_ADJUSTMENT, Math.min(MAX_TOTAL_ADJUSTMENT, rawAdj));
  // The adjustments are the model's own reading of context — matchup, usage, a
  // teammate out, weather. They apply to the model's own share of the estimate
  // only. The market's price already contains all of that, and applying them on
  // top of it counted the same information twice: that is how a coin-flip
  // market (50.5%) became a 70% pick on 2026-09-27, and it missed. On the first
  // 40 settled probability picks, those rated 8+ points above the market won
  // 3 of 8 against a market expecting ~52%; the adjustments were the whole
  // source of those gaps. With a market price present the model now stays
  // within about 3 points of it even with every adjustment maxed (it was ~10),
  // and moves mainly when the line being played
  // differs from the books' line — the one place a real edge shows up.
  const adjustedSample = sampleMean * (1 + adj);

  let projection = adjustedSample;
  let usedMarket = false;
  let marketMean: number | null = null;
  if (hasMarket) {
    marketMean = solveProjectionForMarket(marketLine, pOver!, sigma, input.propType, df);
    const tau = TAU_FRACTION * Math.max(line, 1);
    // Weight on the market: all of it when market-first; else the sample's share by its precision.
    const k = marketFirst ? 1 : (sigma * sigma) / n / ((sigma * sigma) / n + tau * tau);
    projection = k * marketMean + (1 - k) * adjustedSample;
    usedMarket = true;
  }
  projection = Math.max(0, projection);

  // --- tail probability, read at the line actually being played ---
  const pOverAtLine = tailProbability(line, projection, sigma, input.propType, df);
  const raw = input.direction === "OVER" ? pOverAtLine : 1 - pOverAtLine;
  const probability = Math.max(MIN_PROB, Math.min(MAX_PROB, raw));
  const clipped = Math.abs(probability - raw) > 1e-9;

  let marketProbability: number | null = null;
  if (marketMean != null) {
    const mOver = tailProbability(line, marketMean, sigma, input.propType, df);
    marketProbability = input.direction === "OVER" ? mOver : 1 - mOver;
  }

  const note =
    (marketFirst
      ? `Market-first: the books' consensus at line ${line} is the probability; the player's ${n} game${n === 1 ? "" : "s"} and context are evidence only`
      : `Projection ${projection.toFixed(1)} vs line ${line} with spread ${sigma.toFixed(1)}` +
        ` over ${n} game${n === 1 ? "" : "s"}` +
        (usedMarket ? ", anchored to the market's implied mean" : "")) +
    (clipped ? ". Clipped — the raw estimate exceeded what prop markets plausibly allow" : "") +
    ".";

  return { probability, rawProbability: raw, projection, sigma, games: n, usedMarket, clipped, marketProbability, note };
}

/** Prop types whose projection no longer takes the flat teammate-absence boost (2026-10-20). */
export const NO_TEAMMATE_BOOST = new Set(["Receiving Yards", "Receptions"]);

/** Context signals expressed as bounded nudges to the projection. */
export function adjustmentsFrom(prop: ScorablePropInput, bundle: ResearchBundle): number[] {
  const out: number[] = [];
  const m = bundle.matchup;
  if (m?.opponentDefenseRank && m.leagueSize && m.leagueSize > 1) {
    // rank 1 = toughest. Softness in -0.5..0.5, worth up to ±6%.
    const softness = (m.opponentDefenseRank - 1) / (m.leagueSize - 1) - 0.5;
    out.push(softness * 0.12);
  }
  if (m?.environmentFavor != null) {
    // environmentFavor is signed for the pick's direction; the projection is
    // direction-free, so undo that here.
    const signed = prop.direction === "OVER" ? m.environmentFavor : -m.environmentFavor;
    out.push(signed * 0.05);
  }
  const ps = bundle.playerStats;
  if (ps?.usageTrend === "up") out.push(0.04);
  if (ps?.usageTrend === "down") out.push(-0.04);
  if (ps?.snapPct != null && ps.snapPct < 0.5) out.push(-0.06);
  // Not for receiving props: on nflverse 2025, redistributing a teammate's
  // vacated targets did no better than leaving shares alone (task 4), so a
  // flat +6% had no measured basis there. Carries do redistribute; rushing and
  // rush+rec keep it. Gate result in docs/ROADMAP.md.
  if (bundle.news?.teammateAbsencesBoost && !NO_TEAMMATE_BOOST.has(prop.propType)) out.push(0.06);
  if (bundle.historical?.weatherConcern) out.push(-0.05);
  const status = bundle.news?.playerStatus;
  if (status === "doubtful") out.push(-0.12);
  if (status === "questionable" || status === "gtd") out.push(-0.05);
  return out;
}

/**
 * What a pick stores about the clip: the raw P(side) and whether the clip
 * moved it. Null when the probability model did not produce the number.
 */
export function clipRecord(a: { modelProbability?: number | null; modelRawProbability?: number | null }): {
  rawProb: number | null;
  probClipped: boolean | null;
} {
  if (a.modelProbability == null || a.modelRawProbability == null) return { rawProb: null, probClipped: null };
  return { rawProb: a.modelRawProbability, probClipped: Math.abs(a.modelProbability - a.modelRawProbability) > 1e-9 };
}

/**
 * Whether a pick's probability sits on the clip. Picks scored from 2026-11-30
 * say so (probClipped). Older picks carry only the rounded clipped score, so a
 * score at either bound is treated as clipped — the conservative reading, since
 * a clipped leg's EV is refused.
 */
export function isClippedPick(p: { probClipped?: boolean | null; confidenceScore: number; scoringProfile?: string }): boolean {
  if (p.probClipped != null) return p.probClipped;
  if (p.scoringProfile != null && p.scoringProfile !== "distribution") return false;
  return p.confidenceScore <= MIN_PROB * 100 || p.confidenceScore >= MAX_PROB * 100;
}
