import type { Direction } from "@/types";
import { profileFor } from "./bookProfiles";
import { CONSENSUS_DF, isCountProp, medianOf, probOver, probPush, solveMean, specFor, type DistSpec } from "./propDistribution";

/**
 * The market's price for a player prop, built correctly from several books
 * (pure, tested).
 *
 * The previous version took the median of the books' lines but the plain mean
 * of their no-vig probabilities — even when the books were quoting different
 * lines. For yardage props the books disagree on the line ~85-90% of the time,
 * typically by 2-3 yards, and near the median a yard is worth 1.5-3 points of
 * probability, so that average was quietly wrong by several points. It also
 * paired Over and Under without checking they were at the same line.
 *
 * Here each book's quote is de-vigged at its OWN line, turned into the mean
 * that would produce it, and the means are combined. The consensus can then be
 * read at any line — the books' reference line, Underdog's line, PrizePicks'
 * whole-number line — consistently.
 */

export interface RawQuote {
  book: string;
  line: number;
  /** American odds, or null when the book posted only one side. */
  over: number | null;
  under: number | null;
  lastUpdate?: string;
}

export type QuoteStatus =
  | "used"
  | "dfs"
  | "one-sided"
  | "alternate"
  | "juice"
  | "line-outlier"
  | "mean-outlier"
  | "duplicate"
  /** Older than MAX_QUOTE_AGE_MS at the decision time. */
  | "stale"
  /** Quoted after the decision time: using it would be lookahead. */
  | "after-decision";

export interface BookQuote extends RawQuote {
  status: QuoteStatus;
  /** De-vigged P(over) at this book's line. */
  pOver: number | null;
  impliedMean: number | null;
  weight: number;
}

export interface ConsensusModel {
  propType: string;
  mean: number;
  sigma: number;
  df: number;
  /** Weighted median of the lines the used books posted — always a real line. */
  referenceLine: number;
  /** The line at which Over and Under are a coin flip under the consensus. */
  fairLine: number;
  pOverAtReference: number;
  /** Distinct pricing groups behind the consensus. */
  groups: number;
  reliable: boolean;
  /** Lowest and highest line the used books posted. Absent on older stored models. */
  minLine?: number;
  maxLine?: number;
  /**
   * How much of a line move to trust when reading the consensus off its own
   * line. Undefined: LINE_SHIFT_TRUST for the prop type (the default spread).
   * Null: trust the distribution fully.
   */
  lineShiftTrust?: number | null;
  /**
   * Each line a used sportsbook posted, with those books' own de-vigged
   * P(over) there (weighted as the consensus weights them). At a posted line
   * this is the price; the fitted curve only fills in the lines between.
   * Absent on older stored models.
   */
  postedOver?: PostedLine[];
  /** Largest gap, in probability, between the curve and a used book's own price at its own line. */
  bookDisagreement?: number;
  /** Age of the oldest quote behind the consensus at the decision time; null when no decision time or no quote times. */
  maxQuoteAgeMinutes?: number | null;
}

/** One line the books posted, with its own evidence — never borrowed from other lines. */
export interface PostedLine {
  line: number;
  /** The posting books' de-vigged P(over), weighted as the consensus weights them (after monotone smoothing). */
  pOver: number;
  /** Independent pricing groups that posted exactly this line. Absent on older stored models. */
  groups?: number;
  books?: number;
  /** Highest minus lowest P(over) among those books (0 for one book). */
  spread?: number;
  /** True when pOver was pooled with a neighbouring line because the books' prices ran the wrong way. */
  monotoneAdjusted?: boolean;
}

/**
 * σ = a + b × line, fitted to the books' alternate ladders by
 * src/jobs/research/fitConsensusSigma.ts: least squares in probability space
 * over every de-vigged rung, grid search, prices only.
 *
 *   Receiving Yards  a = 13.5, b = 0.27   132 ladders, 6,286 rungs, 13 games
 *                    (the 2026-10-18 slate, fetched 2026-10-17)
 *                    RMSE vs the ladders: CV-prior spread 9.51 pts → 3.30;
 *                    within 5 yards of the main line 3.35 → 3.04,
 *                    over 20 yards away 11.64 → 3.02.
 *
 * In production 2026-10-20 → 2026-11-20 (FITTED_SPREAD_PARAMS), reverted
 * when the pooled outcome interval rose above zero. A fitted prop type read
 * the distribution undamped (no LINE_SHIFT_TRUST).
 */
export const LADDER_FIT_PARAMS: Record<string, { a: number; b: number }> = {
  "Receiving Yards": { a: 13.5, b: 0.27 },
};

/**
 * The spreads production uses: none fitted. Reverted 2026-11-20 under the
 * outcome rule — on held-out and later weeks pooled, the fitted spread read
 * outcomes worse (log-loss +0.0016, 95% +0.0001 to +0.0034, n = 1,064), though
 * it matched the books' alternate prices far better. Every prop type is back
 * on the CV prior × the line with LINE_SHIFT_TRUST damping, the conservative
 * reading at lines the books didn't post. LADDER_FIT_PARAMS stays for
 * research:sigma-validate, which keeps comparing it for information.
 */
export const FITTED_SPREAD_PARAMS: Record<string, { a: number; b: number }> = {};

/**
 * How wide the consensus distribution is, and how much of a line move to
 * believe — what reading the books at another line depends on. Without one,
 * buildConsensus uses the production spread: FITTED_SPREAD_PARAMS where fitted,
 * the CV prior × the line with LINE_SHIFT_TRUST elsewhere.
 */
export interface ConsensusSpread {
  name: string;
  sigma(propType: string, scale: number): number;
  /** Undefined: the default table. Null: no damping. */
  lineShiftTrust(propType: string): number | null | undefined;
}

/** Fewer independent pricing sources than this and the price is flagged as thin. */
export const RELIABLE_MIN_GROUPS = 3;

/**
 * Past this gap between the consensus curve and some book's own price at its
 * own line, the books disagree about where the line is and one curve can't
 * represent them: the price is flagged as thin. Set 2026-11-30 from 2,990
 * stored props: the largest gap per prop is 1.9 pts at the median, 6.8 at the
 * 99th percentile, and above 10 on 9 props — all low-volume props with book
 * lines 2-4 apart. Two were 2026-11-29's Tory Horton (Over 4.5 read 7% where
 * the books posting 4.5 said 45%) and Xavier Restrepo (Under 4.5 read 69.7%,
 * 52.2% by the book posting 4.5), the only "green" pick that weekend.
 */
export const BOOK_DISAGREEMENT_LIMIT = 0.1;

/**
 * A quote this much older than the freshest one in the same fetch counts half
 * toward the consensus, and is flagged stale.
 */
export const STALE_QUOTE_MS = 6 * 3_600_000;

/**
 * The oldest a quote may be at the moment a decision is made and still count.
 * Reuses STALE_QUOTE_MS rather than a new number; not fitted to anything. A
 * consensus built with a decision time (asOf) drops older quotes outright, so
 * a morning price cannot decide an evening bet.
 */
export const MAX_QUOTE_AGE_MS = STALE_QUOTE_MS;

/** A side priced beyond ~-300 is almost always an alternate or stale line. */
export const JUICE_LIMIT = 0.75;

export function americanToProb(price: number): number {
  return price > 0 ? 100 / (price + 100) : -price / (-price + 100);
}

/**
 * Power de-vig: find k with po^k + pu^k = 1 and return po^k. Removes the margin
 * in proportion to each side's odds, correcting the favourite-longshot bias the
 * multiplicative method leaves in (Clarke, Kovalchik & Ingram 2017). For the
 * near-even prices most main-line props carry the two agree closely.
 */
export function powerDevig(over: number, under: number): number | null {
  const k = powerDevigExponent(over, under);
  return k == null ? null : americanToProb(over) ** k;
}

/**
 * The exponent k with po^k + pu^k = 1 — the book's margin, as the power method
 * reads it. Applying a book's main-line k to its one-sided alternate prices is
 * how those are de-vigged for the σ fit.
 */
export function powerDevigExponent(over: number, under: number): number | null {
  const po = americanToProb(over);
  const pu = americanToProb(under);
  if (!(po > 0 && po < 1 && pu > 0 && pu < 1)) return null;
  const f = (k: number) => po ** k + pu ** k - 1;
  let lo = 0.2;
  let hi = 10;
  if (f(lo) * f(hi) > 0) return null;
  for (let i = 0; i < 80; i++) {
    const mid = (lo + hi) / 2;
    if (f(lo) * f(mid) <= 0) hi = mid;
    else lo = mid;
  }
  return (lo + hi) / 2;
}

export function multiplicativeDevig(over: number, under: number): number {
  const po = americanToProb(over);
  const pu = americanToProb(under);
  return po / (po + pu);
}

/**
 * Additive de-vig (mathematically identical to Shin on 2-way props):
 * subtracts half the total overround from each side, clamped to (0, 1).
 */
export function additiveDevig(over: number, under: number): number {
  const po = americanToProb(over);
  const pu = americanToProb(under);
  const vig = po + pu - 1;
  return Math.max(0.001, Math.min(0.999, po - vig / 2));
}

export interface WorstCaseDevigResult {
  /** Conservative fair P(Over): min(Multiplicative, Additive/Shin, Power). */
  over: number;
  /** Conservative fair P(Under): min(1 - Mult, 1 - Add, 1 - Power). */
  under: number;
  multOver: number;
  addOver: number;
  powerOver: number;
  /** Bookmaker overround / hold (e.g. 0.045 = 4.5% hold). */
  hold: number;
  /** Market width in American cents (e.g. -135/+105 -> 30 cents). */
  widthCents: number;
}

/**
 * Worst-Case de-vig (CrazyNinjaOdds / OddsJam conservative standard):
 * computes Multiplicative, Additive/Shin, and Power de-vig and takes the
 * lowest fair win probability for the target side to eliminate false +EV edges.
 */
export function worstCaseDevig(over: number, under: number): WorstCaseDevigResult {
  const po = americanToProb(over);
  const pu = americanToProb(under);
  const multOver = multiplicativeDevig(over, under);
  const addOver = additiveDevig(over, under);
  const powerOver = powerDevig(over, under) ?? multOver;
  const overFair = Math.min(multOver, addOver, powerOver);
  const underFair = Math.min(1 - multOver, 1 - addOver, 1 - powerOver);
  const hold = po + pu - 1;
  // American cent width: e.g. -135/+105 -> 30¢; -110/-110 -> 20¢.
  const norm = (o: number) => (o > 0 ? o - 100 : o + 100);
  const widthCents = Math.abs(norm(over) + norm(under));
  return { over: overFair, under: underFair, multOver, addOver, powerOver, hold, widthCents };
}

export function devig(over: number, under: number): number {
  return powerDevig(over, under) ?? multiplicativeDevig(over, under);
}

function median(xs: number[]): number {
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

function weightedMedian(pairs: { value: number; weight: number }[]): number {
  const s = [...pairs].sort((a, b) => a.value - b.value);
  const total = s.reduce((a, p) => a + p.weight, 0);
  let acc = 0;
  for (const p of s) {
    acc += p.weight;
    if (acc >= total / 2) return p.value;
  }
  return s[s.length - 1].value;
}

/**
 * One main quote per book. A book posting several lines for a player keeps the
 * one nearest a coin flip; the rest are its alternates.
 */
export function selectMainLines(quotes: RawQuote[]): BookQuote[] {
  const out: BookQuote[] = [];
  const byBook = new Map<string, RawQuote[]>();
  for (const q of quotes) (byBook.get(q.book) ?? byBook.set(q.book, []).get(q.book)!).push(q);
  for (const [book, qs] of byBook) {
    const role = profileFor(book).role;
    const scored = qs.map((q) => {
      const paired = q.over != null && q.under != null;
      const pOver = paired ? devig(q.over!, q.under!) : null;
      return { q, pOver };
    });
    const priced = scored.filter((s) => s.pOver != null);
    const main = priced.length
      ? priced.reduce((a, b) => (Math.abs(b.pOver! - 0.5) < Math.abs(a.pOver! - 0.5) ? b : a))
      : scored[0];
    for (const s of scored) {
      const status: QuoteStatus =
        role === "dfs" ? "dfs" : s !== main ? "alternate" : s.pOver == null ? "one-sided" : "used";
      out.push({ ...s.q, book, status, pOver: s.pOver, impliedMean: null, weight: 0 });
    }
  }
  return out;
}

/**
 * How old, at `asOf`, the oldest quote that buildConsensus's decision-time cap
 * checks was: the books' main-line quotes (selectMainLines' "used"), by each
 * one's own lastUpdate. Measured before the cap drops anything, so an age past
 * MAX_QUOTE_AGE_MS is reported rather than hidden — the point is to measure the
 * cap. Quotes after `asOf` are lookahead and ignored. Null when none qualify.
 */
export function oldestCapCheckedQuoteAgeMs(raw: RawQuote[], asOf: Date | number): number | null {
  const at = typeof asOf === "number" ? asOf : asOf.getTime();
  let oldest: number | null = null;
  for (const q of selectMainLines(raw)) {
    if (q.status !== "used" || !q.lastUpdate) continue;
    const age = at - Date.parse(q.lastUpdate);
    if (!Number.isFinite(age) || age < 0) continue;
    if (oldest == null || age > oldest) oldest = age;
  }
  return oldest;
}

export function buildConsensus(
  propType: string,
  raw: RawQuote[],
  opts: {
    spread?: ConsensusSpread;
    /** The decision time. Quotes after it are lookahead; quotes older than MAX_QUOTE_AGE_MS before it are stale. */
    asOf?: Date | number;
  } = {},
): { model: ConsensusModel | null; quotes: BookQuote[] } {
  const quotes = selectMainLines(raw);
  const live = () => quotes.filter((q) => q.status === "used");
  const asOf = opts.asOf == null ? null : typeof opts.asOf === "number" ? opts.asOf : opts.asOf.getTime();
  if (asOf != null) {
    for (const q of live()) {
      if (!q.lastUpdate) continue;
      const age = asOf - Date.parse(q.lastUpdate);
      if (age < 0) q.status = "after-decision";
      else if (age > MAX_QUOTE_AGE_MS) q.status = "stale";
    }
  }

  for (const q of live()) {
    if (americanToProb(q.over!) > JUICE_LIMIT || americanToProb(q.under!) > JUICE_LIMIT) q.status = "juice";
  }
  if (live().length === 0) return { model: null, quotes };

  // A line far from the others is a misprint or a different market. Real
  // disagreement on the feed runs to ~3 yards on a 44-yard line; stored
  // passing-yards outliers sat 27-30 yards off a ~250 consensus.
  const lineMedian = median(live().map((q) => q.line));
  const lineTol = Math.max(isCountProp(propType) ? 1 : 4, 0.08 * lineMedian);
  for (const q of live()) if (Math.abs(q.line - lineMedian) > lineTol) q.status = "line-outlier";
  if (live().length === 0) return { model: null, quotes };

  // One dispersion for every book on this prop, so means are comparable.
  const scale = median(live().map((q) => q.line));
  const fitted = FITTED_SPREAD_PARAMS[propType];
  const spec = opts.spread
    ? { propType, sigma: Math.max(1e-6, opts.spread.sigma(propType, scale)), df: CONSENSUS_DF }
    : fitted
      ? { propType, sigma: Math.max(1e-6, fitted.a + fitted.b * scale), df: CONSENSUS_DF }
      : specFor(propType, scale);
  for (const q of live()) q.impliedMean = solveMean(spec, q.line, q.pOver!);

  // Same line and prices within a group: one source posted twice.
  const seen = new Map<string, BookQuote>();
  for (const q of live()) {
    const g = profileFor(q.book).group;
    const prev = seen.get(g);
    if (prev && prev.line === q.line && Math.abs(prev.over! - q.over!) <= 5 && Math.abs(prev.under! - q.under!) <= 5) {
      q.status = "duplicate";
    } else if (!prev) seen.set(g, q);
  }

  // Split each group's weight across its members, halve stale quotes.
  const groupSize = new Map<string, number>();
  for (const q of live()) {
    const g = profileFor(q.book).group;
    groupSize.set(g, (groupSize.get(g) ?? 0) + 1);
  }
  const freshest = Math.max(...live().map((q) => (q.lastUpdate ? Date.parse(q.lastUpdate) : 0)));
  for (const q of live()) {
    const p = profileFor(q.book);
    const stale = q.lastUpdate && freshest - Date.parse(q.lastUpdate) > STALE_QUOTE_MS;
    q.weight = (p.weight / (groupSize.get(p.group) ?? 1)) * (stale ? 0.5 : 1);
  }

  // With enough books, drop a mean far from the rest.
  if (live().length >= 4) {
    const center = weightedMedian(live().map((q) => ({ value: q.impliedMean!, weight: q.weight })));
    const mad = median(live().map((q) => Math.abs(q.impliedMean! - center)));
    const tol = 2.5 * Math.max(1.4826 * mad, 0.15 * spec.sigma);
    for (const q of live()) if (Math.abs(q.impliedMean! - center) > tol) q.status = "mean-outlier";
  }

  const used = live();
  if (used.length === 0) return { model: null, quotes };
  const totalW = used.reduce((a, q) => a + q.weight, 0);
  const mean = totalW > 0
    ? used.reduce((a, q) => a + q.weight * q.impliedMean!, 0) / totalW
    : used.reduce((a, q) => a + q.impliedMean!, 0) / used.length;
  const referenceLine = weightedMedian(used.map((q) => ({ value: q.line, weight: q.weight || 1 })));
  const groups = new Set(used.map((q) => profileFor(q.book).group)).size;
  const postedOver = postedLines(used);
  const dated = used.filter((q) => q.lastUpdate);
  const maxQuoteAgeMinutes =
    asOf != null && dated.length > 0 ? Math.max(...dated.map((q) => (asOf - Date.parse(q.lastUpdate!)) / 60_000)) : null;
  const model: ConsensusModel = {
    propType,
    mean,
    sigma: spec.sigma,
    df: spec.df,
    referenceLine,
    fairLine: medianOf(spec, mean),
    pOverAtReference: postedOver.find((x) => x.line === referenceLine)?.pOver ?? probOver(spec, mean, referenceLine),
    groups,
    reliable: groups >= RELIABLE_MIN_GROUPS,
    maxQuoteAgeMinutes,
    minLine: Math.min(...used.map((q) => q.line)),
    maxLine: Math.max(...used.map((q) => q.line)),
    ...(opts.spread
      ? { lineShiftTrust: opts.spread.lineShiftTrust(propType) }
      : fitted
        ? { lineShiftTrust: null }
        : {}),
  };
  // How far the curve sits from each book's own price: books that disagree on the line can't be one curve.
  const bookDisagreement = Math.max(...used.map((q) => Math.abs(curveProbOver(model, q.line) - q.pOver!)));
  return {
    model: {
      ...model,
      postedOver,
      bookDisagreement,
      reliable: model.reliable && bookDisagreement <= BOOK_DISAGREEMENT_LIMIT,
    },
    quotes,
  };
}

/**
 * How far beyond the lines the books actually posted a venue line may sit and
 * still be read off the consensus. One point keeps the 1-yard soft Underdog
 * lines, the range LINE_SHIFT_TRUST was measured on. Past it the number is the
 * fitted curve's extrapolation, not a price: on 2026-10-15 Underdog's
 * alternate Under 14.5 on Tory Horton (books 2.5-6.5) read 85% — the 0.7
 * trust's ceiling (0.5 + 0.7 x 0.5), the same for any player — and showed
 * green at 1.30x.
 */
export const QUOTED_RANGE_TOLERANCE = 1;

/** Whether the books' consensus prices `line`, or only extrapolates to it. */
export function pricedAt(m: ConsensusModel, line: number): boolean {
  const lo = m.minLine ?? m.referenceLine;
  const hi = m.maxLine ?? m.referenceLine;
  return line >= lo - QUOTED_RANGE_TOLERANCE - 1e-9 && line <= hi + QUOTED_RANGE_TOLERANCE + 1e-9;
}

function specOf(m: ConsensusModel): DistSpec {
  return { propType: m.propType, sigma: m.sigma, df: m.df };
}

/**
 * How much of the model's per-yard probability change to trust when reading
 * the consensus at a line other than the books' own (pure).
 *
 * Measured on nflverse weekly data 2022-25 (each game predicted from the
 * previous six): moving a yardage line one yard lower raised the Over's actual
 * hit rate by less than the model claimed — receiving 8-14 yds 2.1 pts vs 3.0,
 * rushing 8-14 2.7 vs 3.4, 14-20 1.9 vs 2.4, 20-30 1.2 vs 1.9. About 0.7 of
 * the modelled gain is real on the low lines where soft Underdog lines show
 * up. On 2026-10-04 every green pick was a 1-yard soft line on a line under
 * 16 yards, and the overstated gain is what pushed them past the margin.
 * Applied to all yardage: where the model was already accurate (higher lines)
 * this under-claims slightly, which is the safe direction for an edge.
 */
// Applies to every prop type without a production-fitted spread
// (FITTED_SPREAD_PARAMS, empty since the 2026-11-20 revert).
export const LINE_SHIFT_TRUST: Record<string, number> = {
  "Receiving Yards": 0.7,
  "Rushing Yards": 0.7,
  "Rush+Rec Yards": 0.7,
};

/**
 * The books' own price at each line they posted (pure). Each line carries its
 * own evidence: how many pricing groups posted it and how far apart their
 * prices were. P(over) must not rise as the line rises; where posted prices do
 * (books disagreeing about where the line is), neighbouring lines are pooled,
 * weighted, until they don't (pool-adjacent-violators) and marked adjusted.
 */
export function postedLines(used: BookQuote[]): PostedLine[] {
  const byLine = new Map<number, { w: number; s: number; groups: Set<string>; books: number; ps: number[] }>();
  for (const q of used) {
    const w = q.weight > 0 ? q.weight : 1;
    const e = byLine.get(q.line) ?? { w: 0, s: 0, groups: new Set<string>(), books: 0, ps: [] };
    e.w += w;
    e.s += w * q.pOver!;
    e.groups.add(profileFor(q.book).group);
    e.books += 1;
    e.ps.push(q.pOver!);
    byLine.set(q.line, e);
  }
  const rows = [...byLine.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([line, e]) => ({ line, w: e.w, p: e.s / e.w, groups: e.groups.size, books: e.books, spread: Math.max(...e.ps) - Math.min(...e.ps) }));
  // Pool adjacent violators: blocks of lines whose weighted mean is non-increasing.
  const blocks: { start: number; end: number; w: number; p: number }[] = [];
  rows.forEach((r, i) => {
    blocks.push({ start: i, end: i, w: r.w, p: r.p });
    while (blocks.length > 1 && blocks[blocks.length - 2].p < blocks[blocks.length - 1].p) {
      const b = blocks.pop()!;
      const a = blocks.pop()!;
      blocks.push({ start: a.start, end: b.end, w: a.w + b.w, p: (a.w * a.p + b.w * b.p) / (a.w + b.w) });
    }
  });
  const out: PostedLine[] = [];
  for (const b of blocks) {
    for (let i = b.start; i <= b.end; i++) {
      const r = rows[i];
      out.push({
        line: r.line,
        pOver: b.p,
        groups: r.groups,
        books: r.books,
        spread: r.spread,
        ...(b.end > b.start ? { monotoneAdjusted: true } : {}),
      });
    }
  }
  return out;
}

export type LineReadSource = "EXACT_LINE" | "CURVE";

/** The consensus read at one line, with the evidence for that line alone. */
export interface LineRead {
  line: number;
  pOver: number;
  /** EXACT_LINE: books posted this line, their own price. CURVE: translated from other lines. */
  source: LineReadSource;
  /** Independent pricing groups that posted exactly this line (0 for a curve read). */
  exactLineGroups: number;
  /** Spread of those books' prices at this line; null for a curve read. */
  exactLineSpread: number | null;
  /** Within the range the books posted (a curve read past it is extrapolation). */
  priced: boolean;
  /**
   * Whether this read can call an edge. An exact-line read stands on the
   * books at that line only — RELIABLE_MIN_GROUPS groups that agree within
   * BOOK_DISAGREEMENT_LIMIT — and never inherits the whole market's label
   * (2026-11-29: one book at Restrepo's 4.5 was priced as if three were). A
   * curve read needs the whole consensus reliable and the line priced.
   */
  reliable: boolean;
  maxQuoteAgeMinutes: number | null;
}

/** The consensus at `line`: the books' own price where they posted it, else the curve held between its posted neighbours. */
export function readAtLine(m: ConsensusModel, line: number): LineRead {
  const posted = m.postedOver?.find((x) => x.line === line);
  const age = m.maxQuoteAgeMinutes ?? null;
  if (posted) {
    const groups = posted.groups ?? 0;
    const spread = posted.spread ?? null;
    return {
      line,
      pOver: posted.pOver,
      source: "EXACT_LINE",
      exactLineGroups: groups,
      exactLineSpread: spread,
      priced: true,
      reliable: groups >= RELIABLE_MIN_GROUPS && spread != null && spread <= BOOK_DISAGREEMENT_LIMIT,
      maxQuoteAgeMinutes: age,
    };
  }
  const priced = pricedAt(m, line);
  return {
    line,
    pOver: monotoneCurve(m, line),
    source: "CURVE",
    exactLineGroups: 0,
    exactLineSpread: null,
    priced,
    reliable: m.reliable && priced,
    maxQuoteAgeMinutes: age,
  };
}

/**
 * The consensus P(outcome > line), at any line: the books' own price where a
 * sportsbook posted that line, the fitted curve between posted lines.
 */
export function consensusProbOver(m: ConsensusModel, line: number): number {
  return readAtLine(m, line).pOver;
}

/**
 * The curve, held between the posted prices either side of `line`, so that
 * P(over) never rises with the line across a mix of posted and curve reads.
 */
function monotoneCurve(m: ConsensusModel, line: number): number {
  let p = curveProbOver(m, line);
  const posted = m.postedOver ?? [];
  const below = posted.filter((x) => x.line < line).at(-1);
  const above = posted.find((x) => x.line > line);
  if (below) p = Math.min(p, below.pOver);
  if (above) p = Math.max(p, above.pOver);
  return p;
}

/** The fitted curve's P(outcome > line), damped by LINE_SHIFT_TRUST away from the reference line. */
function curveProbOver(m: ConsensusModel, line: number): number {
  const spec = specOf(m);
  const raw = probOver(spec, m.mean, line);
  const trust = m.lineShiftTrust !== undefined ? m.lineShiftTrust : LINE_SHIFT_TRUST[m.propType];
  if (trust == null || line === m.referenceLine) return raw;
  const atReference = probOver(spec, m.mean, m.referenceLine);
  return atReference + trust * (raw - atReference);
}

/** A pick's three outcomes at one line: win, tie (graded as a void), loss. They sum to 1. */
export interface SideOutcome {
  pWin: number;
  /** Lands exactly on a whole-number line of a count prop: the leg is voided (Underdog) or refunded. */
  pPush: number;
  pLoss: number;
  /** P(win | the leg is graded) = pWin / (pWin + pLoss): the price a pick'em payout is judged against. */
  pWinGivenNoPush: number;
}

/**
 * The consensus outcome for `dir` at `line`. At a line the books posted, their
 * two-way price is already conditional on no tie (a tie refunds there too), so
 * it is pWinGivenNoPush and the tie mass comes from the distribution. Off a
 * posted line the curve's P(over) excludes the tie, and the under takes the rest.
 */
export function consensusSideOutcome(m: ConsensusModel, line: number, dir: Direction): SideOutcome {
  const read = readAtLine(m, line);
  const pPush = probPush(specOf(m), m.mean, line);
  let overCond: number;
  if (read.source === "EXACT_LINE") overCond = read.pOver;
  else {
    const over = read.pOver;
    const under = Math.max(0, 1 - over - pPush);
    overCond = over + under > 0 ? over / (over + under) : 0.5;
  }
  const winCond = dir === "OVER" ? overCond : 1 - overCond;
  const graded = 1 - pPush;
  return { pWin: winCond * graded, pPush, pLoss: (1 - winCond) * graded, pWinGivenNoPush: winCond };
}

/**
 * The consensus probability that `dir` wins at `line`, given it is graded (a
 * tie at a whole-number line on a count prop is a void, not a result).
 */
export function consensusSideProb(m: ConsensusModel, line: number, dir: Direction): number {
  return consensusSideOutcome(m, line, dir).pWinGivenNoPush;
}

export interface HeldOut {
  book: string;
  line: number;
  /** The held-out book's own de-vigged P(over). */
  target: number;
  predicted: number;
}

/**
 * For each book, rebuild the market without it and predict its price at its
 * own line — a leak-free test of how well a method summarises the market.
 * "legacy" is the previous method: the plain mean of the others' P(over),
 * whatever line they were at.
 */
export function leaveOneBookOut(propType: string, raw: RawQuote[], method: "legacy" | "consensus"): HeldOut[] {
  const { quotes } = buildConsensus(propType, raw);
  const targets = quotes.filter((q) => q.status === "used");
  const out: HeldOut[] = [];
  for (const t of targets) {
    const rest = raw.filter((q) => q.book !== t.book);
    let predicted: number | null = null;
    if (method === "consensus") {
      const { model } = buildConsensus(propType, rest);
      if (model) predicted = consensusProbOver(model, t.line);
    } else {
      const ps = rest
        .filter((q) => q.over != null && q.under != null && profileFor(q.book).role !== "dfs")
        .map((q) => multiplicativeDevig(q.over!, q.under!));
      if (ps.length) predicted = ps.reduce((a, b) => a + b, 0) / ps.length;
    }
    if (predicted != null) out.push({ book: t.book, line: t.line, target: t.pOver!, predicted });
  }
  return out;
}

/**
 * The side the books favour at a given line — the side worth considering on a
 * venue posting that line. Chosen at the line actually played, not the books'
 * own: on 2026-10-04 the books leaned Under at their 10.5 on George Holani's
 * receiving yards, but at Underdog's 9.5 the Over was 54.9% — a soft line the
 * board was judging from the wrong side.
 */
export function favouredSide(m: ConsensusModel, line: number): Direction {
  return consensusSideProb(m, line, "OVER") >= 0.5 ? "OVER" : "UNDER";
}
