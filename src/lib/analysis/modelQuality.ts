/**
 * Model-quality metrics: how good are our probabilities, and are we beating the
 * closing line? These *measure* edge rather than assume it — the honest core of
 * a research tool. All pure & deterministic.
 */

/** One decided prediction: model probability of the outcome, and whether it occurred. */
export interface CalibrationItem {
  p: number; // model probability the pick wins/hits, 0..1
  hit: boolean;
}

/**
 * Brier score = mean squared error of probability forecasts (0 = perfect, 0.25 =
 * always guessing 50/50, 1 = confidently wrong). Lower is better.
 */
export function brierScore(items: CalibrationItem[]): number | null {
  if (items.length === 0) return null;
  const sum = items.reduce((s, it) => s + (clamp01(it.p) - (it.hit ? 1 : 0)) ** 2, 0);
  return round4(sum / items.length);
}

/** Logarithmic loss (a.k.a. cross-entropy). Punishes confident wrong calls harder. */
export function logLoss(items: CalibrationItem[]): number | null {
  if (items.length === 0) return null;
  const eps = 1e-6;
  const sum = items.reduce((s, it) => {
    const p = Math.min(1 - eps, Math.max(eps, it.p));
    return s + (it.hit ? -Math.log(p) : -Math.log(1 - p));
  }, 0);
  return round4(sum / items.length);
}

/**
 * "Skill" vs. an uninformed 50/50 baseline (Brier skill score): 1 = perfect,
 * 0 = no better than a coin flip, negative = worse than guessing. Null if empty
 * or degenerate. Useful as a single honest headline number.
 */
export function brierSkillScore(items: CalibrationItem[]): number | null {
  const brier = brierScore(items);
  if (brier == null) return null;
  const base = items.reduce((s, it) => s + (0.5 - (it.hit ? 1 : 0)) ** 2, 0) / items.length; // = 0.25
  if (base === 0) return null;
  return round4(1 - brier / base);
}

/** Reliability curve: predicted vs. realized rate per probability band. */
export interface ReliabilityBucket {
  bucket: string; // e.g. "50-60%"
  predicted: number; // mean predicted prob in band, 0..100
  actual: number; // realized hit rate, 0..100
  count: number;
}

export function reliabilityCurve(
  items: CalibrationItem[],
  edges: number[] = [0, 0.5, 0.6, 0.7, 0.8, 1.01],
): ReliabilityBucket[] {
  const out: ReliabilityBucket[] = [];
  for (let i = 0; i < edges.length - 1; i++) {
    const lo = edges[i];
    const hi = edges[i + 1];
    const inBand = items.filter((it) => it.p >= lo && it.p < hi);
    const hits = inBand.filter((it) => it.hit).length;
    out.push({
      bucket: `${Math.round(lo * 100)}-${Math.round(Math.min(hi, 1) * 100)}%`,
      predicted:
        inBand.length > 0
          ? round1((inBand.reduce((s, it) => s + it.p, 0) / inBand.length) * 100)
          : round1(((lo + Math.min(hi, 1)) / 2) * 100),
      actual: inBand.length > 0 ? round1((hits / inBand.length) * 100) : 0,
      count: inBand.length,
    });
  }
  return out;
}

// ---- Closing Line Value ----

/** Entry & closing no-vig probability of the chosen side. */
export interface CLVItem {
  entryProb: number;
  closingProb: number;
  won?: boolean; // optional: settled outcome, to correlate CLV with results
  /** Settlement status; a "void" pick is left out (see clvSummary). */
  status?: string;
}

export interface CLVSummary {
  count: number; // items with both entry & closing captured
  avgClv: number; // mean (closing − entry) in percentage points
  beatCloseRate: number; // % of picks where the market moved toward our side
  positive: number;
  negative: number;
  neutral: number;
  /** Voided picks with both probabilities, left out of everything above. */
  voidExcluded: number;
}

/**
 * CLV = closing prob − entry prob (in percentage points). Positive means the
 * market moved *toward* your side after you took it — the strongest leading
 * indicator that a pick had genuine edge, independent of the single-game result.
 * Voided picks are left out: a line that moves because the player was ruled
 * inactive is news, not the market disagreeing with the pick.
 */
export function clvSummary(items: CLVItem[]): CLVSummary {
  const captured = items.filter((it) => Number.isFinite(it.entryProb) && Number.isFinite(it.closingProb));
  const valid = captured.filter((it) => it.status !== "void");
  const voidExcluded = captured.length - valid.length;
  if (valid.length === 0) {
    return { count: 0, avgClv: 0, beatCloseRate: 0, positive: 0, negative: 0, neutral: 0, voidExcluded };
  }
  let sum = 0;
  let positive = 0;
  let negative = 0;
  let neutral = 0;
  for (const it of valid) {
    const clv = it.closingProb - it.entryProb;
    sum += clv;
    if (clv > 0.0005) positive++;
    else if (clv < -0.0005) negative++;
    else neutral++;
  }
  return {
    count: valid.length,
    avgClv: round2((sum / valid.length) * 100),
    beatCloseRate: round1((positive / valid.length) * 100),
    positive,
    negative,
    neutral,
    voidExcluded,
  };
}

/** One slate's CLV next to every pick through that slate (slate dates are "YYYY-MM-DD", so they compare as strings). */
export function clvDayAndToDate(
  items: (CLVItem & { date: string })[],
  day: string,
): { day: CLVSummary; toDate: CLVSummary } {
  return {
    day: clvSummary(items.filter((it) => it.date === day)),
    toDate: clvSummary(items.filter((it) => it.date <= day)),
  };
}

function clamp01(x: number): number {
  return Math.max(0, Math.min(1, x));
}
function round1(x: number) {
  return Math.round(x * 10) / 10;
}
function round2(x: number) {
  return Math.round(x * 100) / 100;
}
function round4(x: number) {
  return Math.round(x * 10000) / 10000;
}

/**
 * Every captured closing line in exactly one bucket, so the rows shown always
 * add up to the captured total (2026-11-30: the card showed 54↑ / 74↓ of 160
 * and the other 32 — unchanged — were nowhere on the page).
 */
export function clvBuckets(s: CLVSummary): { captured: number; rows: { key: "up" | "down" | "unchanged" | "void"; label: string; n: number }[] } {
  return {
    captured: s.count + s.voidExcluded,
    rows: [
      { key: "up", label: "Moved toward the pick", n: s.positive },
      { key: "down", label: "Moved against it", n: s.negative },
      { key: "unchanged", label: "Unchanged (under 0.05 pp)", n: s.neutral },
      { key: "void", label: "Voided pick, not scored", n: s.voidExcluded },
    ],
  };
}

/**
 * The green-pick panel's rows, each pick in exactly one: green at its entered
 * payout; no payout entered but green at an assumed standard 1.87×; no payout
 * entered and not green even then. (The loader's unpricedAtStandard is a
 * subset of unpriced; two bare counts read as two separate groups.)
 */
export function greenPanelRows(board: { green: unknown[]; unpriced: unknown[]; unpricedAtStandard: unknown[] }): { label: string; n: number }[] {
  return [
    { label: "Green at the entered payout", n: board.green.length },
    { label: "No payout entered — would be green at an assumed 1.87×", n: board.unpricedAtStandard.length },
    { label: "No payout entered — not green even at 1.87×", n: board.unpriced.length - board.unpricedAtStandard.length },
  ];
}
