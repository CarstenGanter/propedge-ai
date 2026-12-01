import { oldestCapCheckedQuoteAgeMs, readAtLine } from "@/lib/analysis/marketConsensus";
import { consensusOf, parseSnapshot } from "@/lib/marketSnapshot";

export interface DecisionLineRead {
  /** The books' posted price at the line, the curve between posted lines, or null with no current read. */
  source: "EXACT_LINE" | "CURVE" | null;
  /** Three agreeing groups at an exact line; for a curve read, a reliable market and a line within what was posted. */
  reliable: boolean;
}

/**
 * How the books priced `line` at the decision time, by the board's rules: the
 * 6 h quote cap and lookahead applied at `at` (consensusOf), the line's own
 * evidence (readAtLine). Pure — the stored snapshot is all it reads.
 */
export function decisionLineRead(marketDataJson: string | null, line: number, at: Date): DecisionLineRead {
  const consensus = consensusOf(parseSnapshot(marketDataJson), { asOf: at });
  if (!consensus) return { source: null, reliable: false };
  const read = readAtLine(consensus, line);
  return { source: read.source, reliable: read.reliable };
}

/** The only read Playable accepts: three agreeing book groups posted this exact line, current at the decision. */
export function isExactLineConsensus(r: DecisionLineRead): boolean {
  return r.source === "EXACT_LINE" && r.reliable;
}

/** Prisma's Int is 32-bit: about 24.8 days in ms. */
const MAX_INT32 = 2_147_483_647;

/**
 * What to store when a decision is made on a prop — Underdog's line or payout
 * typed, or a slip saved: the time, and how old the oldest quote the 6 h cap
 * checks was then (oldestCapCheckedQuoteAgeMs, timestamps exactly as
 * consensusOf feeds the cap: each quote's lastUpdate, else the fetch time). A
 * snapshot with no stored quotes is judged by its fetch time, as consensusOf
 * judges it. Null age when there is nothing timed to measure, or when it would
 * not fit the column (a slip entered weeks after the fact, which is no
 * decision-time measurement anyway).
 */
export function decisionQuoteRecord(marketDataJson: string | null, at: Date): { decisionAt: Date; quoteAgeAtDecisionMs: number | null } {
  const snap = parseSnapshot(marketDataJson);
  let age: number | null = null;
  if (snap?.quotes?.length) {
    age = oldestCapCheckedQuoteAgeMs(
      snap.quotes.map((q) => ({ book: q.book, line: q.line, over: q.over, under: q.under, lastUpdate: q.lastUpdate ?? snap.fetchedAt })),
      at,
    );
  } else if (snap?.fetchedAt) {
    const d = at.getTime() - Date.parse(snap.fetchedAt);
    age = Number.isFinite(d) && d >= 0 ? d : null;
  }
  return { decisionAt: at, quoteAgeAtDecisionMs: age != null && age <= MAX_INT32 ? Math.round(age) : null };
}
