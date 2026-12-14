import { parseSnapshot } from "@/lib/marketSnapshot";
import { scanPrizePicksEdges } from "@/lib/prizePicksScanner";
import { PRIZEPICKS_FIVE_FLEX_BAR } from "@/lib/analysis/pickemMath";
import { prizePicksFlexSlipEV } from "@/lib/prizePicksFlexBuilder";
import { wilsonInterval } from "@/lib/analytics";
import { settleProp } from "@/lib/settlement";
import type { LineReadSource } from "@/lib/analysis/marketConsensus";

export interface HistoricalPrizePicksPropRow {
  id: string;
  date: string;
  sport: string;
  playerName: string;
  team: string;
  opponent: string;
  propType: string;
  line: number;
  status: string;
  actualResult: number | null;
  marketDataJson: string | null;
  placedReal: boolean;
}

export type ScannerGrade = "hit" | "miss" | "push" | "void" | "ungraded";

export interface GradedScannerEdge {
  propId: string;
  date: string;
  sport: string;
  playerName: string;
  team: string;
  opponent: string;
  propType: string;
  direction: "OVER" | "UNDER";
  prizePicksLine: number;
  booksLine: number;
  prob: number;
  flexValue: number;
  source: LineReadSource;
  actualResult: number | null;
  grade: ScannerGrade;
  placedReal: boolean;
}

export interface ScorecardBucket {
  label: string;
  total: number;
  hits: number;
  misses: number;
  pushes: number;
  voids: number;
  ungraded: number;
  decided: number;
  /** Non-push hit rate (0..100), or null when decided === 0. */
  hitRate: number | null;
  /** Wilson 95% confidence interval in percentage points (0..100). */
  wilsonLow: number | null;
  wilsonHigh: number | null;
  /** Hit rate minus PrizePicks 5-Flex break-even (54.25%), in percentage points. */
  edgeOverBar: number | null;
  /** Empirical 5-Flex ROI (%) if every leg hit at `hitRate` (null when decided === 0). */
  impliedFiveFlexRoi: number | null;
  /** Mean projected win probability across all edges in this bucket (0..100). */
  avgProjectedProb: number | null;
}

export interface PrizePicksScorecard {
  barPercent: number;
  overall: ScorecardBucket;
  bySport: ScorecardBucket[];
  bySource: ScorecardBucket[];
  byPropType: ScorecardBucket[];
  byPlacement: ScorecardBucket[];
  recent: GradedScannerEdge[];
}

function summarizeBucket(label: string, rows: GradedScannerEdge[]): ScorecardBucket {
  let hits = 0;
  let misses = 0;
  let pushes = 0;
  let voids = 0;
  let ungraded = 0;
  for (const r of rows) {
    if (r.grade === "hit") hits++;
    else if (r.grade === "miss") misses++;
    else if (r.grade === "push") pushes++;
    else if (r.grade === "void") voids++;
    else ungraded++;
  }
  const decided = hits + misses;
  const hitRate = decided > 0 ? (hits / decided) * 100 : null;
  const ci = decided > 0 ? wilsonInterval(hits, decided) : null;
  const barPct = PRIZEPICKS_FIVE_FLEX_BAR * 100;
  const edgeOverBar = hitRate != null ? hitRate - barPct : null;
  const impliedFiveFlexRoi =
    hitRate != null
      ? ((prizePicksFlexSlipEV([hitRate / 100, hitRate / 100, hitRate / 100, hitRate / 100, hitRate / 100])?.ev ?? 0) * 100)
      : null;
  const avgProjectedProb =
    rows.length > 0 ? (rows.reduce((sum, r) => sum + r.prob, 0) / rows.length) * 100 : null;

  return {
    label,
    total: rows.length,
    hits,
    misses,
    pushes,
    voids,
    ungraded,
    decided,
    hitRate,
    wilsonLow: ci ? ci.low : null,
    wilsonHigh: ci ? ci.high : null,
    edgeOverBar,
    impliedFiveFlexRoi,
    avgProjectedProb,
  };
}

function groupBy(rows: GradedScannerEdge[], keyOf: (r: GradedScannerEdge) => string): ScorecardBucket[] {
  const map = new Map<string, GradedScannerEdge[]>();
  for (const r of rows) {
    const k = keyOf(r);
    const list = map.get(k);
    if (list) list.push(r);
    else map.set(k, [r]);
  }
  return [...map.entries()]
    .map(([label, list]) => summarizeBucket(label, list))
    .sort((a, b) => b.decided - a.decided || b.total - a.total || a.label.localeCompare(b.label));
}

/**
 * Replay the PrizePicks +EV Scanner across historical stored props at each
 * prop's own fetch timestamp (zero lookahead) and grade every triggered edge
 * against its exact PrizePicks line and direction.
 */
export function buildPrizePicksScorecard(rows: HistoricalPrizePicksPropRow[]): PrizePicksScorecard {
  const edges: GradedScannerEdge[] = [];

  for (const row of rows) {
    const snap = parseSnapshot(row.marketDataJson);
    if (!snap || snap.venues?.prizepicks == null) continue;
    // Evaluate at the prop's own fetch time so the 6-hour freshness rule matches live scanning.
    const asOf = snap.fetchedAt ? new Date(Date.parse(snap.fetchedAt) + 60_000) : new Date(`${row.date}T18:00:00Z`);
    const found = scanPrizePicksEdges([row], new Set(), asOf);
    if (found.length === 0) continue;
    const e = found[0];

    let grade: ScannerGrade = "ungraded";
    if (row.status === "void") {
      grade = "void";
    } else if (row.actualResult != null) {
      const settled = settleProp(e.prizePicksLine, e.direction, row.actualResult);
      if (settled === "hit" || settled === "miss" || settled === "push") grade = settled;
    }

    edges.push({
      propId: row.id,
      date: row.date,
      sport: row.sport,
      playerName: row.playerName,
      team: row.team,
      opponent: row.opponent,
      propType: row.propType,
      direction: e.direction,
      prizePicksLine: e.prizePicksLine,
      booksLine: e.booksLine,
      prob: e.prob,
      flexValue: e.flexValue,
      source: e.source,
      actualResult: row.actualResult,
      grade,
      placedReal: row.placedReal,
    });
  }

  // Sort newest date first, then graded ahead of ungraded, then highest EV.
  edges.sort(
    (a, b) =>
      b.date.localeCompare(a.date) ||
      (a.grade === "ungraded" ? 1 : 0) - (b.grade === "ungraded" ? 1 : 0) ||
      b.flexValue - a.flexValue,
  );

  return {
    barPercent: PRIZEPICKS_FIVE_FLEX_BAR * 100,
    overall: summarizeBucket("All Scanner Edges", edges),
    bySport: groupBy(edges, (r) => r.sport),
    bySource: groupBy(edges, (r) => (r.source === "EXACT_LINE" ? "3-Book Exact" : "Curve")),
    byPropType: groupBy(edges, (r) => r.propType),
    byPlacement: groupBy(edges, (r) => (r.placedReal ? "Placed real" : "Passed / unbet")),
    recent: edges.slice(0, 30),
  };
}
