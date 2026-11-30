import {
  cumulativePLSeries,
  profitLossBy,
  summarizeBankroll,
  type BankrollRecord,
  type BankrollSummaryData,
  type PLByGroup,
} from "@/lib/analytics";

/** A stored entry kept for history but left out of P/L until a receipt settles it. */
export const LEGACY_UNRESOLVED = "legacy_unresolved";
/** The prop-type bucket for a slip whose legs are different prop types. */
export const MIXED_PROPS = "Mixed props (multi-leg)";
/** The sport bucket for a slip whose legs span sports. */
export const MIXED_SPORTS = "Mixed sports";

export interface LedgerExclusions {
  /** Simulated (not placed) slips and singles. */
  simulated: number;
  demo: number;
  /** Kept intact, excluded until a receipt confirms them. */
  legacyUnresolved: number;
  /** Real entries in a different sport from the one being viewed. */
  otherSport: number;
  /** Real entries whose sport cannot be told (e.g. a manual adjustment) — shown only under All. */
  unknownSport: number;
}

/**
 * The real-money ledger: what was actually staked and returned. Every P/L
 * number on a page — the headline, the tables, the bankroll chart — is computed
 * from this one list, so they cannot disagree. Before 2026-11-30 the headline
 * summed every bankroll row (simulated slips included) while the by-sport table
 * silently dropped every slip, and the chart ignored the sport filter.
 */
export function canonicalLedger(
  all: BankrollRecord[],
  sport: string,
): { entries: BankrollRecord[]; excluded: LedgerExclusions } {
  const excluded: LedgerExclusions = { simulated: 0, demo: 0, legacyUnresolved: 0, otherSport: 0, unknownSport: 0 };
  const entries: BankrollRecord[] = [];
  for (const e of all) {
    if (e.isDemo) excluded.demo++;
    else if (e.placedReal !== true) excluded.simulated++;
    else if (e.ledgerStatus === LEGACY_UNRESOLVED) excluded.legacyUnresolved++;
    else if (sport !== "All" && e.sport == null) excluded.unknownSport++;
    else if (sport !== "All" && e.sport !== sport) excluded.otherSport++;
    else entries.push(e);
  }
  return { entries, excluded };
}

/** The sport and prop type a slip is filed under: its legs' own when they agree, a mixed bucket when they don't. */
export function entryCategory(legs: { sport: string; propType: string }[]): { sport?: string; propType?: string } {
  if (legs.length === 0) return {};
  const sports = new Set(legs.map((l) => l.sport));
  const types = new Set(legs.map((l) => l.propType));
  return {
    sport: sports.size === 1 ? legs[0].sport : MIXED_SPORTS,
    propType: types.size === 1 ? legs[0].propType : MIXED_PROPS,
  };
}

export interface LedgerViews {
  summary: BankrollSummaryData;
  bySport: PLByGroup[];
  byPropType: PLByGroup[];
  series: { date: string; bankroll: number; profitLoss: number }[];
  excluded: LedgerExclusions;
}

/** Headline, tables and chart from the same canonical entries. */
export function ledgerViews(all: BankrollRecord[], sport: string, startingAmount: number): LedgerViews {
  const { entries, excluded } = canonicalLedger(all, sport);
  return {
    summary: summarizeBankroll(entries, startingAmount),
    bySport: profitLossBy(entries, (e) => e.sport ?? "Unknown"),
    byPropType: profitLossBy(entries, (e) => e.propType ?? (e.entryType === "manual_adjustment" ? "Manual adjustment" : "Unknown")),
    series: cumulativePLSeries(entries, startingAmount),
    excluded,
  };
}
