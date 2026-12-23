import { describe, expect, it } from "vitest";
import { buildConsensus, consensusSideProb, favouredSide, readAtLine, type RawQuote } from "@/lib/analysis/marketConsensus";
import type { MarketSnapshot } from "@/lib/marketSnapshot";
import { liveOddsProvider } from "@/lib/providers/oddsProvider";
import { halfLineBracket } from "@/lib/analysis/halfLineBracket";
import { isPlayableLeg } from "./autoScoutPlan";
import { MIN_RUSHING_CURVE_LINE, scanPrizePicksEdges, scanVenueEdges } from "./prizePicksScanner";
import { teamsMatch } from "@/lib/utils/teamName";

const NOW = new Date("2026-12-13T17:05:00Z");
const FRESH = "2026-12-13T17:00:00Z";

function makeSnapshot(propType: string, bookQuotes: RawQuote[], prizepicksLine?: number, asOf = NOW, fetchedAt = FRESH): string {
  const dated = bookQuotes.map((q) => ({ ...q, lastUpdate: q.lastUpdate ?? fetchedAt }));
  const { model, quotes } = buildConsensus(propType, dated, { asOf });
  const snap: MarketSnapshot = {
    v: 2,
    source: "The Odds API",
    fetchedAt,
    consensus: model ?? undefined,
    quotes: quotes.map((q) => ({ book: q.book, line: q.line, over: q.over, under: q.under, status: q.status, lastUpdate: q.lastUpdate })),
    venues: prizepicksLine != null ? { prizepicks: prizepicksLine } : undefined,
  };
  return JSON.stringify(snap);
}

describe("scanPrizePicksEdges — low-line QB Rushing Yards guard", () => {
  it("blocks CURVE extrapolation on Rushing Yards at or below MIN_RUSHING_CURVE_LINE (Bryce Young 2.5 -> PP 1.5)", () => {
    const md = makeSnapshot(
      "Rushing Yards",
      [
        { book: "fanduel", line: 2.5, over: -110, under: -110 },
        { book: "draftkings", line: 2.5, over: -110, under: -110 },
        { book: "betmgm", line: 2.5, over: -110, under: -110 },
        { book: "betrivers", line: 1.5, over: -180, under: 140 },
        { book: "betonlineag", line: 2.5, over: -112, under: -112 },
      ],
      1.5,
    );
    expect(MIN_RUSHING_CURVE_LINE).toBe(7.5);
    const edges = scanPrizePicksEdges(
      [
        {
          id: "p1",
          playerName: "Bryce Young",
          team: "Carolina Panthers",
          opponent: "New Orleans Saints",
          propType: "Rushing Yards",
          line: 2.5,
          marketDataJson: md,
        },
      ],
      new Set(),
      NOW,
    );
    expect(edges).toEqual([]);
  });

  it("still allows normal RB CURVE edges above 7.5 Rushing Yards", () => {
    const rbMd = makeSnapshot(
      "Rushing Yards",
      [
        { book: "fanduel", line: 55.5, over: -135, under: 105 },
        { book: "draftkings", line: 55.5, over: -135, under: 105 },
        { book: "betmgm", line: 55.5, over: -135, under: 105 },
        { book: "betrivers", line: 52.5, over: -155, under: 120 },
        { book: "betonlineag", line: 55.5, over: -135, under: 105 },
      ],
      53.5,
    );
    const edges = scanPrizePicksEdges(
      [
        {
          id: "p2",
          playerName: "Feature Back",
          team: "Team A",
          opponent: "Team B",
          propType: "Rushing Yards",
          line: 55.5,
          marketDataJson: rbMd,
        },
      ],
      new Set(),
      NOW,
    );
    expect(edges.length).toBe(1);
    expect(edges[0].direction).toBe("OVER");
  });
});

describe("whole-number push-conditional probability parity (liveOddsProvider & favouredSide)", () => {
  it("prices whole-number count lines (Julius Randle Assists OVER 4 vs books 4.5) conditionally on no-push", async () => {
    const now = new Date();
    const fresh = now.toISOString();
    const quotes: RawQuote[] = [
      { book: "fanduel", line: 4.5, over: 112, under: -140, lastUpdate: fresh },
      { book: "draftkings", line: 4.5, over: 110, under: -138, lastUpdate: fresh },
      { book: "betmgm", line: 4.5, over: 115, under: -145, lastUpdate: fresh },
      { book: "betrivers", line: 3.5, over: -190, under: 150, lastUpdate: fresh },
    ];
    const { model } = buildConsensus("Assists", quotes, { asOf: now });
    expect(model).not.toBeNull();
    const unconditionalOver = readAtLine(model!, 4).pOver;
    const expectedOver = consensusSideProb(model!, 4, "OVER");
    expect(unconditionalOver).toBeLessThan(0.5);
    expect(expectedOver).toBeGreaterThan(0.54);
    expect(expectedOver - unconditionalOver).toBeGreaterThan(0.05);
    expect(favouredSide(model!, 4)).toBe("OVER");

    const md = makeSnapshot("Assists", quotes, 4, now, fresh);
    const market = await liveOddsProvider.getMarket({
      playerName: "Julius Randle",
      sport: "NBA",
      league: "NBA",
      team: "Brooklyn Nets",
      opponent: "Boston Celtics",
      propType: "Assists",
      line: 4,
      marketLine: 4.5,
      direction: "OVER",
      marketDataJson: md,
    });
    expect(market?.probOverAtLine).toBeCloseTo(expectedOver, 4);
    expect(market?.probOverAtLine).toBeGreaterThan(0.54);
  });
});

describe("scanVenueEdges — a whole-number line with half-lines posted either side", () => {
  const row = (md: string) => ({ id: "w1", playerName: "J. Randle", team: "Nets", opponent: "Celtics", propType: "Assists", line: 4.5, marketDataJson: md });
  const books = ["fanduel", "draftkings", "betmgm"];
  // Over 4.5 at +100/-120, Under 3.5 at +150/-190: Over 4 is well ahead once the tie is refunded.
  const upper = books.map((book) => ({ book, line: 4.5, over: 100, under: -120 }));
  const lower = ["bovada", "betonlineag", "betrivers"].map((book) => ({ book, line: 3.5, over: -190, under: 150 }));
  const scan = (quotes: RawQuote[]) => scanVenueEdges([row(makeSnapshot("Assists", quotes, 4))], new Set(), { now: NOW, minFlexValue: 1 });

  it("prices the leg from those half-lines, not the curve, and records how many books stand behind the thinner one", () => {
    const [edge] = scan([...upper, ...lower]);
    const bracket = halfLineBracket([...upper, ...lower].map((q) => ({ ...q, lastUpdate: FRESH })), 4, NOW)!;
    expect(edge).toMatchObject({ source: "HALF_LINES", direction: "OVER", lineGroups: 3 });
    expect(edge.prob).toBeCloseTo(bracket.pOverGraded, 10);
    expect(edge.pPush).toBeCloseTo(bracket.pPush, 10);
  });

  it("is only playable in Auto-Scout with three books at each half-line", () => {
    expect(isPlayableLeg(scan([...upper, ...lower])[0])).toBe(true);
    const thin = scan([...upper, lower[0]])[0];
    expect(thin).toMatchObject({ source: "HALF_LINES", lineGroups: 1 });
    expect(isPlayableLeg(thin)).toBe(false);
  });

  it("drops the leg when the half-lines are too thin, and falls back to the curve when only one was posted", () => {
    expect(scan([upper[0], lower[0]])).toEqual([]);
    for (const e of scan(upper)) expect(e.source).toBe("CURVE");
  });
});

describe("teamsMatch — city abbreviation normalization", () => {
  it("matches ESPN LA/NY abbreviations against Odds API full city names", () => {
    expect(teamsMatch("LA Clippers", "Los Angeles Clippers")).toBe(true);
    expect(teamsMatch("LA Lakers", "Los Angeles Lakers")).toBe(true);
    expect(teamsMatch("NY Knicks", "New York Knicks")).toBe(true);
    expect(teamsMatch("LA Rams", "Los Angeles Rams")).toBe(true);
    expect(teamsMatch("SF 49ers", "San Francisco 49ers")).toBe(true);
    expect(teamsMatch("LA Clippers", "Los Angeles Lakers")).toBe(false);
  });
});
