import { readAtLine } from "@/lib/analysis/marketConsensus";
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
