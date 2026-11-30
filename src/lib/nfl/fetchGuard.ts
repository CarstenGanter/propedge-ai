/**
 * The duplicate-fetch guard (decided 2026-10-26): a slate is bought once.
 * A second fetch for the same date re-buys every game (~48 credits on a
 * November Sunday, about half the month's cushion), so it runs only with an
 * explicit override. Pure; ingest.ts reads the stored slate quotes.
 */

export interface PreviousFetch {
  /** When the last slate quote for the date was fetched. */
  at: Date;
  /** Games that fetch priced. */
  games: number;
}

/** The slate fetch already made for `date`, judged by the slate date of the games it priced. */
export function previousSlateFetch(
  quotes: { eventId: string; commenceTime: Date; fetchedAt: Date }[],
  date: string,
  toSlate: (iso: string) => string,
): PreviousFetch | null {
  const forDate = quotes.filter((q) => toSlate(q.commenceTime.toISOString()) === date);
  if (forDate.length === 0) return null;
  return {
    at: new Date(Math.max(...forDate.map((q) => q.fetchedAt.getTime()))),
    games: new Set(forDate.map((q) => q.eventId)).size,
  };
}

/** Why a fetch is refused as a repeat, or null when it may run. */
export function refetchBlock(previous: PreviousFetch | null, allowRefetch: boolean): string | null {
  if (!previous || allowRefetch) return null;
  const at = previous.at.toLocaleTimeString("en-US", { timeZone: "America/Chicago", hour: "numeric", minute: "2-digit" });
  return `Already fetched for this date at ${at} Central (${previous.games} game${previous.games === 1 ? "" : "s"}). Tick "Fetch again" to buy it a second time.`;
}

/**
 * Games the credit ledger shows were already bought by a slate fetch: every
 * paid request is logged (CreditSpend) as it returns, with its endpoint, so a
 * fetch whose quotes never got stored — a crash or restart mid-run — still
 * counts as made. Pure: parses the logged path ".../events/{id}/odds".
 */
export function ledgerSlateFetch(
  rows: { endpoint: string; status: number; at: Date }[],
  eventIds: string[],
): PreviousFetch | null {
  const wanted = new Set(eventIds);
  const paid = new Map<string, Date>();
  for (const r of rows) {
    if (r.status !== 200) continue;
    const m = /\/events\/([^/?]+)\/odds/.exec(r.endpoint);
    if (!m || !wanted.has(m[1])) continue;
    const prev = paid.get(m[1]);
    if (!prev || r.at > prev) paid.set(m[1], r.at);
  }
  if (paid.size === 0) return null;
  return { at: new Date(Math.max(...[...paid.values()].map((d) => d.getTime()))), games: paid.size };
}

/** The later and larger of two records of a previous fetch. */
export function mergePreviousFetch(a: PreviousFetch | null, b: PreviousFetch | null): PreviousFetch | null {
  if (!a) return b;
  if (!b) return a;
  return { at: a.at > b.at ? a.at : b.at, games: Math.max(a.games, b.games) };
}
