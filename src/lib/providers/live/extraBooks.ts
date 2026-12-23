import { buildConsensus, favouredSide, type RawQuote } from "@/lib/analysis/marketConsensus";
import { profileFor } from "@/lib/analysis/bookProfiles";
import { pickByName } from "@/lib/utils/playerName";
import { teamsMatch } from "@/lib/utils/teamName";
import type { FetchedQuote, FetchPropsResult } from "./theOddsApi";

/**
 * Add sportsbooks from a second feed to props already fetched (pure, tested).
 * SportsGameOdds carries Caesars, which our ten paid Odds API books leave out;
 * a sixth or seventh independent book is what turns some whole-number lines
 * into ones with three books at each half-line. A book the prop already has is
 * never added twice, and pick'em lines are only taken from the first feed.
 */
export function addExtraBooks(result: FetchPropsResult, extra: FetchedQuote[]): { result: FetchPropsResult; added: number } {
  const added: FetchedQuote[] = [];
  const props = result.props.map((p) => {
    const sameMarket = extra.filter((q) => q.propType === p.propType && teamsMatch(q.homeTeam, p.homeTeam) && teamsMatch(q.awayTeam, p.awayTeam));
    const match = pickByName([...new Set(sameMarket.map((q) => q.playerName))], p.playerName, (n) => n);
    const have = new Set((p.quotes ?? []).map((q) => q.book));
    const fresh = sameMarket.filter((q) => q.playerName === match && !have.has(q.book) && profileFor(q.book).role === "sportsbook");
    const event = result.quotes.find((q) => teamsMatch(q.homeTeam, p.homeTeam) && teamsMatch(q.awayTeam, p.awayTeam));
    if (fresh.length === 0 || !event) return p;

    const raw = (q: RawQuote): RawQuote => ({ book: q.book, line: q.line, over: q.over, under: q.under, lastUpdate: q.lastUpdate });
    const { model, quotes } = buildConsensus(p.propType, [...(p.quotes ?? []), ...fresh].map(raw));
    if (!model) return p;
    // Stored under the first feed's game and player, so one prop keeps one quote history.
    added.push(...fresh.map((q) => ({ ...event, ...raw(q), playerName: p.playerName, propType: p.propType })));
    return {
      ...p,
      direction: favouredSide(model, p.venues?.underdog ?? model.referenceLine),
      line: model.referenceLine,
      projection: Math.round(model.fairLine * 10) / 10,
      noVigProbOver: Math.round(model.pOverAtReference * 1000) / 1000,
      bookCount: model.groups,
      comparableLines: [...new Set(quotes.filter((q) => q.status === "used").map((q) => q.line))],
      consensus: model,
      quotes,
    };
  });
  return { result: { ...result, props, quotes: [...result.quotes, ...added] }, added: added.length };
}
