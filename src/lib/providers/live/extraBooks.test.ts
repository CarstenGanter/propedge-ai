import { describe, expect, it } from "vitest";
import { buildConsensus, favouredSide } from "@/lib/analysis/marketConsensus";
import { addExtraBooks } from "./extraBooks";
import type { FetchedQuote, FetchPropsResult, NormalizedProp } from "./theOddsApi";

const GAME = { sportKey: "icehockey_nhl", eventId: "odds-1", commenceTime: "2026-12-23T00:00:00Z", homeTeam: "Columbus Blue Jackets", awayTeam: "Montréal Canadiens" };
const quote = (book: string, line: number, over: number, under: number, more: Partial<FetchedQuote> = {}): FetchedQuote => ({
  ...GAME, playerName: "Nick Suzuki", propType: "Shots on Goal", book, line, over, under, ...more,
});

/** A paid result holding one prop, built from its quotes the way the Odds API client builds it. */
function paid(quotes: FetchedQuote[]): FetchPropsResult {
  const { model, quotes: priced } = buildConsensus("Shots on Goal", quotes);
  const prop: NormalizedProp = {
    playerName: "Nick Suzuki", propType: "Shots on Goal", homeTeam: GAME.homeTeam, awayTeam: GAME.awayTeam, commenceTime: GAME.commenceTime, league: "NHL",
    direction: favouredSide(model!, 3), line: model!.referenceLine, projection: 0, noVigProbOver: 0, bookCount: model!.groups, comparableLines: [],
    consensus: model!, quotes: priced, venues: { prizepicks: 3 },
  };
  return { status: { ok: true, remaining: 100, used: 1 }, props: [prop], events: 1, pricedEvents: [], sportKey: GAME.sportKey, quotes, failedEvents: [] };
}
const base = () => paid([quote("fanduel", 2.5, -140, 110), quote("draftkings", 2.5, -135, 105), quote("prizepicks", 3, -119, -119)]);

describe("addExtraBooks", () => {
  const extra = (more: Partial<FetchedQuote> = {}) =>
    quote("williamhill_us", 3.5, 150, -190, { sportKey: "sgo_nhl", eventId: "sgo-9", homeTeam: "Columbus Blue Jackets", awayTeam: "Montreal Canadiens", ...more });

  it("adds a book we did not buy, filed under the paid feed's game", () => {
    const before = base();
    const { result, added } = addExtraBooks(before, [extra()]);
    expect(added).toBe(1);
    expect(result.props[0].bookCount).toBe(3);
    expect(result.props[0].quotes!.map((q) => q.book)).toContain("williamhill_us");
    expect(result.props[0].venues).toEqual({ prizepicks: 3 });
    expect(result.quotes.at(-1)).toMatchObject({ ...GAME, book: "williamhill_us", line: 3.5, over: 150, under: -190 });
    expect(before.quotes).toHaveLength(3);
  });

  it("gives the consensus the same books would have given from one feed", () => {
    const { result } = addExtraBooks(base(), [extra()]);
    const whole = paid([...base().quotes, extra()]);
    expect(result.props[0].consensus!.pOverAtReference).toBeCloseTo(whole.props[0].consensus!.pOverAtReference, 10);
    expect(result.props[0].consensus!.fairLine).toBeCloseTo(whole.props[0].consensus!.fairLine, 10);
  });

  it("never counts a book twice, and takes no pick'em line from the second feed", () => {
    const before = base();
    const { result, added } = addExtraBooks(before, [extra({ book: "fanduel" }), extra({ book: "underdog" })]);
    expect(added).toBe(0);
    expect(result.props[0]).toBe(before.props[0]);
  });

  it("leaves other players, stats and games alone", () => {
    const others = [extra({ playerName: "Cole Caufield" }), extra({ propType: "Points" }), extra({ homeTeam: "Dallas Stars" })];
    expect(addExtraBooks(base(), others).added).toBe(0);
  });
});
