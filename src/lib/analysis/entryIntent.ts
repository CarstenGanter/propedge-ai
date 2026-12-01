/**
 * Two separate facts about a saved slip, never merged into one flag:
 *  - quote status: is the multiplier the one Underdog actually showed for
 *    exactly these legs, or the builder's estimate (the product of the picks'
 *    payout tags)?
 *  - entry intent: was this a recommended (+EV) bet, a real entry kept only
 *    for tracking, or a simulation?
 * A real entry is always saveable whatever its EV: tracking every placed slip
 * matters more than keeping the record flattering.
 */
export type QuoteStatus = "ESTIMATED" | "PLATFORM_CONFIRMED";
export type EntryIntent = "RECOMMENDED" | "TRACKED_NEGATIVE_EV" | "SIMULATED";
export const QUOTE_STATUSES: readonly QuoteStatus[] = ["ESTIMATED", "PLATFORM_CONFIRMED"];
export const ENTRY_INTENTS: readonly EntryIntent[] = ["RECOMMENDED", "TRACKED_NEGATIVE_EV", "SIMULATED"];

/**
 * What a confirmed quote is a quote for: every leg's pick, line, side and payout
 * tag, plus the total. Order-independent. Any change gives a different key, so
 * a confirmation cannot outlive the legs it was given for.
 */
export function quoteKey(
  legs: { pickId: string; line: number; direction: string; pickMultiplier?: number | null }[],
  multiplier: number,
): string {
  const parts = legs.map((l) => `${l.pickId}|${l.line}|${l.direction}|${l.pickMultiplier ?? "std"}`).sort();
  return `${parts.join(";")}@${multiplier}`;
}

/** Confirmed only while the confirmation was given for exactly the slip as it now stands. */
export function quoteStatusFor(confirmedKey: string | null, currentKey: string): QuoteStatus {
  return confirmedKey != null && confirmedKey === currentKey ? "PLATFORM_CONFIRMED" : "ESTIMATED";
}

/**
 * Recommended means the books' own probabilities clear the slip's price, with no
 * leg claiming more than prop markets plausibly allow. The model's numbers
 * never make a slip "recommended": they have scored worse than the market's.
 */
export function isRecommended(econ: { verdict: string; overconfident: boolean }, source: "books" | "model"): boolean {
  return source === "books" && econ.verdict === "positive" && !econ.overconfident;
}

/**
 * RECOMMENDED needs every leg priced by three agreeing books at its exact line
 * (Playable on the board). A slip with any curve-priced, thin or unpriced leg
 * is still saved, as a tracked real entry; the client's claim is not trusted.
 */
export function capEntryIntent(intent: EntryIntent | null, everyLegExactLine: boolean): EntryIntent | null {
  return intent === "RECOMMENDED" && !everyLegExactLine ? "TRACKED_NEGATIVE_EV" : intent;
}

export function entryIntentFor(p: { placedReal: boolean; recommended: boolean }): EntryIntent {
  if (!p.placedReal) return "SIMULATED";
  return p.recommended ? "RECOMMENDED" : "TRACKED_NEGATIVE_EV";
}

/**
 * What the server stores, whatever the client sent: a slip not placed is always
 * SIMULATED; unknown values are dropped rather than guessed.
 */
export function normalizeEntryMeta(input: { placedReal: boolean; quoteStatus?: string | null; entryIntent?: string | null }): {
  quoteStatus: QuoteStatus | null;
  entryIntent: EntryIntent | null;
  multiplierProvenance: "user_entered" | "suggested" | null;
} {
  const quoteStatus = QUOTE_STATUSES.includes(input.quoteStatus as QuoteStatus) ? (input.quoteStatus as QuoteStatus) : null;
  const claimed = ENTRY_INTENTS.includes(input.entryIntent as EntryIntent) ? (input.entryIntent as EntryIntent) : null;
  const entryIntent: EntryIntent | null = !input.placedReal ? "SIMULATED" : claimed === "SIMULATED" ? null : claimed;
  return {
    quoteStatus,
    entryIntent,
    multiplierProvenance: quoteStatus === "PLATFORM_CONFIRMED" ? "user_entered" : quoteStatus === "ESTIMATED" ? "suggested" : null,
  };
}
