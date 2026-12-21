/**
 * Pure NHL slate-date & market configuration helpers.
 *
 * NHL slates are keyed to US Eastern time so West Coast puck drops
 * (10:00–10:30 PM ET) stay on the right game night.
 */

const EASTERN_DAY = new Intl.DateTimeFormat("en-CA", {
  timeZone: "America/New_York",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

/** Convert an instant (ISO string or Date) into an Eastern-time "YYYY-MM-DD" slate date. */
export function toNhlSlateDate(input: Date | string): string {
  const d = typeof input === "string" ? new Date(input) : input;
  return EASTERN_DAY.format(d);
}

/** Today's NHL slate date in Eastern time. */
export function todayNhlSlate(now = new Date()): string {
  return toNhlSlateDate(now);
}

/**
 * Default NHL pick'em market: Shots on Goal ONLY (1 Odds API credit per game!).
 * Shots on Goal is the highest-liquidity, softest NHL pick'em market on both
 * PrizePicks and Underdog, making cross-sport NBA+NFL+NHL slips very cheap.
 */
export const NHL_DEFAULT_MARKETS: readonly string[] = ["Shots on Goal"];

/** Cap NHL games per auto-fetch to keep monthly credit spend tiny (~6 credits/night max). */
export const NHL_DEFAULT_MAX_GAMES = 6;
