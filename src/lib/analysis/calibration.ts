import type { PickRecord } from "@/lib/analytics";

export interface CalibrationPoint {
  bucket: string; // e.g. "70-79"
  /** Average predicted confidence (0..100); null when the bin is empty. */
  predicted: number | null;
  /** Actual hit rate (0..100); null when the bin is empty — never 0%, which would read as "every pick missed". */
  actual: number | null;
  count: number; // decided picks in bucket
}

const BUCKETS: [number, number, string][] = [
  [0, 60, "Below 60"],
  [60, 70, "60-69"],
  [70, 80, "70-79"],
  [80, 90, "80-89"],
  [90, 101, "90-100"],
];

/**
 * Compare predicted confidence to realized hit rate per bucket. Only decided
 * picks (hit/miss) count — pushes/voids/pending are excluded.
 */
export function computeCalibration(picks: PickRecord[]): CalibrationPoint[] {
  return BUCKETS.map(([lo, hi, label]) => {
    const inBucket = picks.filter(
      (p) =>
        (p.status === "hit" || p.status === "miss") &&
        p.confidenceScore >= lo &&
        p.confidenceScore < hi,
    );
    const hits = inBucket.filter((p) => p.status === "hit").length;
    if (inBucket.length === 0) return { bucket: label, predicted: null, actual: null, count: 0 };
    const predicted = inBucket.reduce((s, p) => s + p.confidenceScore, 0) / inBucket.length;
    const actual = (hits / inBucket.length) * 100;
    return {
      bucket: label,
      predicted: Math.round(predicted * 10) / 10,
      actual: Math.round(actual * 10) / 10,
      count: inBucket.length,
    };
  });
}

/** Recent performance trend: rolling hit-rate over the last N decided picks by date. */
export function recentTrend(
  picks: PickRecord[],
  windowSize = 10,
): { date: string; hitRate: number }[] {
  const decided = picks
    .filter((p) => p.status === "hit" || p.status === "miss")
    .sort((a, b) => a.date.localeCompare(b.date));
  const out: { date: string; hitRate: number }[] = [];
  for (let i = 0; i < decided.length; i++) {
    const start = Math.max(0, i - windowSize + 1);
    const window = decided.slice(start, i + 1);
    const hits = window.filter((p) => p.status === "hit").length;
    out.push({
      date: decided[i].date,
      hitRate: Math.round((hits / window.length) * 1000) / 10,
    });
  }
  return out;
}
