/**
 * Pure NBA slate-date & market configuration helpers.
 *
 * NBA slates are keyed to US Eastern time so late West Coast tipoffs
 * (10:00–10:30 PM ET, which are the next day in UTC) stay on the right game night.
 */

const EASTERN_DAY = new Intl.DateTimeFormat("en-CA", {
  timeZone: "America/New_York",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

/** Convert an instant (ISO string or Date) into an Eastern-time "YYYY-MM-DD" slate date. */
export function toNbaSlateDate(input: Date | string): string {
  const d = typeof input === "string" ? new Date(input) : input;
  return EASTERN_DAY.format(d);
}

/** Today's NBA slate date in Eastern time. */
export function todayNbaSlate(now = new Date()): string {
  return toNbaSlateDate(now);
}

export interface NbaMarketOption {
  propType: string;
  note: string;
  defaultOn: boolean;
}

/**
 * NBA prop markets available from The Odds API (1 credit per market per game).
 * Defaults to the 3 highest-liquidity pick'em markets so a 4-game fetch costs
 * only 12 credits — safe alongside the monthly 500-credit free budget.
 */
export const NBA_MARKET_OPTIONS: NbaMarketOption[] = [
  { propType: "Points", note: "Deepest liquidity across all 8 books", defaultOn: true },
  { propType: "Rebounds", note: "Strongest injury/rotation sensitivity", defaultOn: true },
  { propType: "Assists", note: "High pick'em mispricing frequency", defaultOn: true },
  { propType: "Pts+Reb+Ast", note: "Popular combo market on Underdog/PrizePicks", defaultOn: false },
  { propType: "3-Pointers Made", note: "Discrete low-count market (higher variance)", defaultOn: false },
  { propType: "Steals+Blocks", note: "Thinner book depth; check 3-book exact line", defaultOn: false },
];

export const NBA_DEFAULT_MARKETS: readonly string[] = NBA_MARKET_OPTIONS.filter((m) => m.defaultOn).map(
  (m) => m.propType,
);

/** Default cap on games fetched per NBA slate to protect the 500-credit free tier. */
export const NBA_DEFAULT_MAX_GAMES = 4;
