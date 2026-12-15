import type { Direction, SettlementStatus, TeamStatus, WagerStatus } from "@/types";

/**
 * Determine hit/miss/push from an actual stat result vs the line & direction.
 * Returns "pending" when the result is unknown.
 */
/**
 * The line a pick is graded against: the one actually played. Scoring already
 * uses the Underdog line when it has been entered; settlement used the
 * sportsbook's, so a result landing between the two lines was graded against a
 * number that was never bet.
 */
export function playedLine(line: number, underdogLine: number | null | undefined): number {
  return underdogLine != null && Number.isFinite(underdogLine) ? underdogLine : line;
}

/**
 * A pick's line as it should be shown: the line played (Underdog's, once it is
 * known), and the books' line beside it when the two differ. Showing the books'
 * line alone made a correct "UNDER 24.5 → 23, hit" read as "UNDER 22.5 → 23".
 */
export function pickLineLabel(p: { line: number; underdogLine?: number | null }): { played: number; books: number | null } {
  const played = playedLine(p.line, p.underdogLine);
  return { played, books: played !== p.line ? p.line : null };
}

export function settleProp(
  line: number,
  direction: Direction,
  actualResult: number | null | undefined,
): SettlementStatus {
  if (actualResult == null || Number.isNaN(actualResult)) return "pending";
  if (actualResult === line) return "push";
  const over = actualResult > line;
  const isHit = direction === "OVER" ? over : !over;
  return isHit ? "hit" : "miss";
}

export function settlementToWager(status: SettlementStatus): WagerStatus {
  switch (status) {
    case "hit":
      return "won";
    case "miss":
      return "lost";
    case "push":
      return "push";
    case "void":
      return "void";
    default:
      return "pending";
  }
}

export interface BankrollResult {
  stake: number;
  payout: number;
  profitLoss: number;
  status: WagerStatus;
}

/**
 * P/L for a single-pick entry. Underdog does not offer true singles, so for
 * simulation we default to even money (2x) unless a payout multiplier is set.
 */
export function settleSingle(
  stake: number,
  settlement: SettlementStatus,
  payoutMultiplier = 2,
): BankrollResult {
  const status = settlementToWager(settlement);
  switch (status) {
    case "won": {
      const payout = round2(stake * payoutMultiplier);
      return { stake, payout, profitLoss: round2(payout - stake), status };
    }
    case "lost":
      return { stake, payout: 0, profitLoss: round2(-stake), status };
    case "push":
    case "void":
      return { stake, payout: stake, profitLoss: 0, status };
    default:
      return { stake, payout: 0, profitLoss: 0, status: "pending" };
  }
}

/** A slip leg's result, with the player's team when known (frozen at submission, or from the pick). */
export type ParlayLegResult = SettlementStatus | { status: SettlementStatus; team?: string | null };

export type SettlementRule =
  | "pending"
  | "all_hit"
  | "loss"
  | "refund_under_two_legs"
  | "refund_single_team"
  | "reduced_needs_payout"
  | "reduced_confirmed"
  | "prizepicks_flex_win"
  | "prizepicks_flex_partial"
  | "prizepicks_flex_loss";

export type SlipPayoutMode = "standard" | "prizepicks_flex";

/**
 * Official PrizePicks Flex Play standard-pick payout multipliers (total return
 * including stake), keyed by active leg count (after any push/DNP reverts) →
 * hits required → multiplier. Verified against prizepicks.com (2026-12):
 *  - 6-Flex: 6/6 = 25x, 5/6 = 2x, 4/6 = 0.4x
 *  - 5-Flex: 5/5 = 10x, 4/5 = 2x, 3/5 = 0.4x
 *  - 4-Flex: 4/4 = 6x, 3/4 = 1.5x
 *  - 3-Flex: 3/3 = 3x, 2/3 = 1x (57.74% per-leg break-even)
 *  - 2 active (reverted from 3-Flex): 2/2 = 3x (Power Play)
 */
export const PRIZEPICKS_FLEX_PAYOUTS: Record<number, Record<number, number>> = {
  6: { 6: 25, 5: 2, 4: 0.4 },
  5: { 5: 10, 4: 2, 3: 0.4 },
  4: { 4: 6, 3: 1.5 },
  3: { 3: 3, 2: 1 },
  2: { 2: 3 },
};

/** Max (all-hit) multiplier for a PrizePicks Flex slip of `legs` picks. */
export function prizePicksFlexMaxMultiplier(legs: number): number {
  return PRIZEPICKS_FLEX_PAYOUTS[legs]?.[legs] ?? 10;
}

/**
 * Settle a PrizePicks Flex Play slip (standard picks) with automatic push/DNP
 * tier reversion: e.g. a 5-Flex with 1 push reverts to a 4-Flex. When a
 * receipt-verified `confirmedPayout` is present, it always takes precedence
 * (PrizePicks Flex multipliers can vary on reverted/localized/adjusted slips).
 */
export function settlePrizePicksFlex(
  stake: number,
  legs: ParlayLegResult[],
  opts: { confirmedPayout?: number | null; topMultiplier?: number | null } = {},
): EntrySettlement {
  const rows = legs.map((l) => (typeof l === "string" ? { status: l, team: null } : { status: l.status, team: l.team ?? null }));
  if (rows.length === 0 || rows.some((r) => r.status === "pending")) {
    return { status: "pending", payout: null, profitLoss: null, rule: "pending" };
  }
  const refund = (rule: SettlementRule): EntrySettlement => ({ status: "void", payout: round2(stake), profitLoss: 0, rule });
  const active = rows.filter((r) => r.status !== "push" && r.status !== "void");
  const removed = rows.length - active.length;
  if (active.length < 2) return refund("refund_under_two_legs");
  if (active.every((r) => r.team != null) && new Set(active.map((r) => r.team)).size < 2) {
    return refund("refund_single_team");
  }
  if (opts.confirmedPayout != null && Number.isFinite(opts.confirmedPayout) && opts.confirmedPayout >= 0) {
    const payout = round2(opts.confirmedPayout);
    const profitLoss = round2(payout - stake);
    return {
      status: profitLoss > 0 ? "won" : profitLoss === 0 ? "void" : "lost",
      payout,
      profitLoss,
      rule: "reduced_confirmed",
    };
  }
  const hits = active.filter((r) => r.status === "hit").length;
  const table = PRIZEPICKS_FLEX_PAYOUTS[active.length];
  if (!table) {
    return { status: "provisional_reduced", payout: null, profitLoss: null, rule: "reduced_needs_payout" };
  }
  // Honor dynamic PrizePicks top multipliers (e.g. 9x instead of 10x) when no legs were reverted and all hit.
  const mult =
    removed === 0 &&
    hits === active.length &&
    opts.topMultiplier != null &&
    Number.isFinite(opts.topMultiplier) &&
    opts.topMultiplier > 1
      ? opts.topMultiplier
      : (table[hits] ?? 0);
  const payout = round2(stake * mult);
  const profitLoss = round2(payout - stake);
  if (profitLoss > 0) {
    return { status: "won", payout, profitLoss, rule: "prizepicks_flex_win" };
  }
  if (profitLoss === 0 && mult > 0) {
    return { status: "void", payout, profitLoss: 0, rule: "prizepicks_flex_win" };
  }
  if (mult > 0) {
    return { status: "lost", payout, profitLoss, rule: "prizepicks_flex_partial" };
  }
  return { status: "lost", payout: 0, profitLoss: round2(-stake), rule: "prizepicks_flex_loss" };
}

export interface EntrySettlement {
  status: "pending" | "won" | "lost" | "void" | "provisional_reduced";
  /** Total returned (stake included); null while pending or provisional. */
  payout: number | null;
  profitLoss: number | null;
  rule: SettlementRule;
}

/**
 * Settle a pick'em slip from its legs.
 *
 * Underdog Standard rules, verified by the user against Underdog's Help Center
 * (articles 10982402, 8974260, 11010091; as of 2026-11):
 *  1. A tie counts as a void: the leg is removed.
 *  2. Fewer than 2 legs left → full refund, whether the remaining leg won or
 *     lost (as on the 2026-10-25 receipt: Dillon void, Hill missed → $3 back).
 *  3. The legs left all from one team → full refund. Applied only when every
 *     remaining leg's team is known; an unknown team never forces a refund.
 *  4. 2+ legs left across 2+ teams: a miss → lost; all hit → paid at a reduced
 *     tier. The reduced payout is NOT computed here: legs can carry unequal
 *     payout tags and Underdog re-prices correlated picks (down for positive
 *     correlation, up for negative), so the old geometric-mean shortcut
 *     (multiplier^(left/n)) fabricated a number. The slip is marked
 *     provisional_reduced ("needs payout") until the payout Underdog paid is
 *     confirmed.
 *  5. Every leg hit, none removed → paid at the slip's multiplier.
 * A pure function of its inputs: settling the same slip twice gives the same
 * result, and callers write it with set (never increment), so re-running
 * settlement cannot double-count.
 */
export function settleParlay(
  stake: number,
  multiplier: number,
  legs: ParlayLegResult[],
  opts: { confirmedPayout?: number | null; payoutMode?: SlipPayoutMode } = {},
): EntrySettlement {
  if (opts.payoutMode === "prizepicks_flex") {
    return settlePrizePicksFlex(stake, legs, { confirmedPayout: opts.confirmedPayout, topMultiplier: multiplier });
  }
  const rows = legs.map((l) => (typeof l === "string" ? { status: l, team: null } : { status: l.status, team: l.team ?? null }));
  if (rows.length === 0 || rows.some((r) => r.status === "pending")) {
    return { status: "pending", payout: null, profitLoss: null, rule: "pending" };
  }
  const refund = (rule: SettlementRule): EntrySettlement => ({ status: "void", payout: round2(stake), profitLoss: 0, rule });
  const active = rows.filter((r) => r.status !== "push" && r.status !== "void");
  const removed = rows.length - active.length;

  if (active.length < 2) return refund("refund_under_two_legs");
  // Only when every remaining leg's team is known: an unknown team never forces a refund.
  if (active.every((r) => r.team != null) && new Set(active.map((r) => r.team)).size < 2) return refund("refund_single_team");
  if (active.some((r) => r.status === "miss")) return { status: "lost", payout: 0, profitLoss: round2(-stake), rule: "loss" };
  if (removed === 0) {
    const payout = round2(stake * multiplier);
    return { status: "won", payout, profitLoss: round2(payout - stake), rule: "all_hit" };
  }
  if (opts.confirmedPayout != null && Number.isFinite(opts.confirmedPayout) && opts.confirmedPayout >= 0) {
    const payout = round2(opts.confirmedPayout);
    return { status: "won", payout, profitLoss: round2(payout - stake), rule: "reduced_confirmed" };
  }
  return { status: "provisional_reduced", payout: null, profitLoss: null, rule: "reduced_needs_payout" };
}

/**
 * What a slip's settlement writes to the Parlay row and its bankroll entry. A
 * provisional slip keeps its bankroll entry pending, so it stays out of P/L
 * until its payout is confirmed.
 */
export function settlementWrites(r: EntrySettlement): {
  parlay: { status: string; actualPayout: number | null; profitLoss: number | null; settlementRule: SettlementRule };
  entry: { status: WagerStatus; payout: number; profitLoss: number };
} {
  const final = r.status === "won" || r.status === "lost" || r.status === "void";
  return {
    parlay: { status: r.status, actualPayout: final ? r.payout : null, profitLoss: final ? r.profitLoss : null, settlementRule: r.rule },
    entry: final
      ? { status: r.status as WagerStatus, payout: r.payout ?? 0, profitLoss: r.profitLoss ?? 0 }
      : { status: "pending", payout: 0, profitLoss: 0 },
  };
}

// ---- Team moneyline ----

/** Profit on a winning moneyline bet from American odds. */
export function moneylinePayout(stake: number, priceAmerican: number): number {
  return priceAmerican > 0
    ? stake * (priceAmerican / 100)
    : stake * (100 / Math.abs(priceAmerican));
}

/** Settle a team moneyline bet. Defaults to even money if no price is known. */
export function settleTeamMoneyline(
  stake: number,
  priceAmerican: number | null | undefined,
  status: TeamStatus,
): BankrollResult {
  const price = priceAmerican ?? 100; // even money fallback
  switch (status) {
    case "win": {
      const profit = round2(moneylinePayout(stake, price));
      return { stake, payout: round2(stake + profit), profitLoss: profit, status: "won" };
    }
    case "loss":
      return { stake, payout: 0, profitLoss: round2(-stake), status: "lost" };
    case "push":
      return { stake, payout: stake, profitLoss: 0, status: "push" };
    case "void":
      return { stake, payout: stake, profitLoss: 0, status: "void" };
    default:
      return { stake, payout: 0, profitLoss: 0, status: "pending" };
  }
}

/** Determine a team pick's status from the game's actual winner. */
export function settleTeamResult(
  recommendedSide: "HOME" | "AWAY" | "DRAW",
  actualWinner: "HOME" | "AWAY" | "DRAW" | null | undefined,
): TeamStatus {
  if (!actualWinner) return "pending";
  return recommendedSide === actualWinner ? "win" : "loss";
}

function round2(x: number): number {
  return Math.round(x * 100) / 100;
}
