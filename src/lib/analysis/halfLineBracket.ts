import { profileFor } from "./bookProfiles";
import {
  americanToProb,
  BOOK_DISAGREEMENT_LIMIT,
  JUICE_LIMIT,
  MAX_QUOTE_AGE_MS,
  postedLines,
  RELIABLE_MIN_GROUPS,
  selectMainLines,
  type RawQuote,
} from "./marketConsensus";

/**
 * A whole-number pick'em line priced from the half-lines the books posted on
 * either side of it (pure, tested). For a stat that only takes whole values,
 * Over 4 is the same event as Over 4.5 and Under 4 the same as Under 3.5, so
 * both are book prices; what's left between them is the chance of a tie.
 *
 * Used by the Scanner and Auto-Scout in place of the fitted curve, which
 * guesses the tie from a distribution. On 429 graded PrizePicks lines
 * (Dec 2026) this read outcomes better than the curve — log-loss 0.6933 vs
 * 0.6978 — but no better than a coin flip (0.6931): it removes false edges
 * rather than finding real ones. The NFL board's consensus does not use it.
 */
export interface HalfLineBracket {
  /** P(over | not a tie): what a pick'em payout is judged against. */
  pOverGraded: number;
  pPush: number;
  /** Independent pricing groups behind the thinner of the two half-lines. */
  minGroups: number;
  /** RELIABLE_MIN_GROUPS groups across the two lines, agreeing at each and in the right order. */
  reliable: boolean;
}

export function halfLineBracket(quotes: RawQuote[], line: number, asOf: Date | number): HalfLineBracket | null {
  if (!Number.isInteger(line)) return null;
  const at = typeof asOf === "number" ? asOf : asOf.getTime();
  const near = selectMainLines(quotes).filter((q) => {
    if (q.status !== "used" || Math.abs(q.line - line) !== 0.5) return false;
    if (americanToProb(q.over!) > JUICE_LIMIT || americanToProb(q.under!) > JUICE_LIMIT) return false;
    const age = q.lastUpdate ? at - Date.parse(q.lastUpdate) : 0;
    return age >= 0 && age <= MAX_QUOTE_AGE_MS;
  });
  // Books sharing a pricing source share its weight, as in the consensus.
  const members = new Map<string, number>();
  for (const q of near) members.set(profileFor(q.book).group, (members.get(profileFor(q.book).group) ?? 0) + 1);
  const posted = postedLines(near.map((q) => ({ ...q, weight: profileFor(q.book).weight / members.get(profileFor(q.book).group)! })));
  const below = posted.find((p) => p.line === line - 0.5);
  const above = posted.find((p) => p.line === line + 0.5);
  if (!below || !above) return null;

  const pOver = above.pOver;
  const pUnder = 1 - below.pOver;
  return {
    pOverGraded: pOver / (pOver + pUnder),
    pPush: Math.max(0, 1 - pOver - pUnder),
    minGroups: Math.min(below.groups ?? 0, above.groups ?? 0),
    reliable:
      members.size >= RELIABLE_MIN_GROUPS &&
      Math.max(below.spread ?? 0, above.spread ?? 0) <= BOOK_DISAGREEMENT_LIMIT &&
      !below.monotoneAdjusted &&
      !above.monotoneAdjusted,
  };
}
