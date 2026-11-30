import { buildConsensus, readAtLine, type LineRead, type RawQuote } from "./marketConsensus";

/**
 * The books' read at a venue line from books that posted exactly that line,
 * or null when none did. Production and research go through this one path —
 * buildConsensus (main lines, juice, outliers, duplicates, stale quotes) and
 * readAtLine (the line's own groups and spread) — so a backtest filters and
 * prices an exact line the same way live scoring does. (Before 2026-11-30
 * research had its own filter, which kept a book's alternate lines and
 * weighted groups differently.)
 */
export function exactLineRead(
  propType: string,
  quotes: RawQuote[],
  line: number,
  opts: { asOf?: Date | number } = {},
): LineRead | null {
  const { model } = buildConsensus(propType, quotes, opts);
  if (!model) return null;
  const read = readAtLine(model, line);
  return read.source === "EXACT_LINE" ? read : null;
}

/** The exact-line P(over), or null when no sportsbook posted the line. */
export function exactLineProbOver(propType: string, quotes: RawQuote[], line: number, opts: { asOf?: Date | number } = {}): number | null {
  return exactLineRead(propType, quotes, line, opts)?.pOver ?? null;
}
