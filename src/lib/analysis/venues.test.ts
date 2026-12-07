import { describe, expect, it } from "vitest";
import {
  bestPrizePicksSide,
  mergeAvailability,
  mergeUnderdogLine,
  prizePicksFlexValue,
  prizePicksValue,
  readVenueLine,
  underdogPricesLookReal,
  underdogValue,
} from "./venues";
import { PRIZEPICKS_FIVE_FLEX_BAR, PRIZEPICKS_LEG_BAR, valueVerdict } from "./pickemMath";
import { buildConsensus } from "./marketConsensus";
import { normalizeEvent } from "@/lib/providers/live/theOddsApi";
import ev from "@/lib/providers/live/__fixtures__/nfl-event-ten-bookmakers.json";

describe("mergeUnderdogLine", () => {
  it("never overwrites a line the user typed", () => {
    expect(mergeUnderdogLine({ line: 43.5, source: "manual" }, 44.5)).toEqual({ line: 43.5, source: "manual" });
  });
  it("treats a line typed before sources were recorded as manual", () => {
    expect(mergeUnderdogLine({ line: 43.5, source: null }, 44.5)).toEqual({ line: 43.5, source: "manual" });
  });
  it("fills a blank and refreshes its own earlier value", () => {
    expect(mergeUnderdogLine({ line: null, source: null }, 44.5)).toEqual({ line: 44.5, source: "feed" });
    expect(mergeUnderdogLine({ line: 44.5, source: "feed" }, 45.5)).toEqual({ line: 45.5, source: "feed" });
  });
  it("keeps the last feed value when the feed goes quiet", () => {
    expect(mergeUnderdogLine({ line: 44.5, source: "feed" }, undefined)).toEqual({ line: 44.5, source: "feed" });
    expect(mergeUnderdogLine({ line: null, source: null }, undefined)).toEqual({ line: null, source: null });
  });
});

describe("mergeAvailability", () => {
  it("marks seen props as offered but never infers 'not offered' from silence", () => {
    expect(mergeAvailability(null, 44.5)).toBe(true);
    expect(mergeAvailability(null, undefined)).toBeNull();
    expect(mergeAvailability(false, 44.5)).toBe(false); // the user said so
  });
});

describe("reading venue lines (real feed)", () => {
  const props = normalizeEvent(ev as never, "americanfootball_nfl", "NFL");
  const metcalf = props.find((p) => p.playerName === "DK Metcalf" && p.propType === "Receiving Yards")!;

  it("reads PrizePicks' 41.5 on Metcalf at the price of the books that posted 41.5, not the curve", () => {
    // FanDuel and BetRivers posted 41.5 at about a coin flip; the curve through every book read ~55%.
    const read = readVenueLine(metcalf.consensus!, 41.5, "OVER");
    expect(read.lineGap).toBeLessThan(0);
    expect(read.probAtVenue).toBeGreaterThan(0.48);
    expect(read.probAtVenue).toBeLessThan(0.52);
    expect(read.flag).toBe("none");
  });

  it("picks the side the books favour at PrizePicks' line", () => {
    const { dir, read } = bestPrizePicksSide(metcalf.consensus!, 41.5);
    expect(dir).toBe("OVER");
    expect(prizePicksValue(read)).toBeCloseTo(read.probAtVenue / PRIZEPICKS_LEG_BAR, 12);
  });

  it("values an Underdog line at the entered payout, standard when blank", () => {
    const read = readVenueLine(metcalf.consensus!, 44.5, "OVER");
    expect(underdogValue(read, null)).toBeCloseTo(read.probAtVenue * 1.87, 12);
    expect(underdogValue(read, 1.54)).toBeLessThan(underdogValue(read, null));
  });

  it("flags nothing when the venue posts the books' own line", () => {
    const { model } = buildConsensus("Receiving Yards", [
      { book: "fanduel", line: 30.5, over: -115, under: -115 },
      { book: "draftkings", line: 30.5, over: -112, under: -118 },
    ]);
    expect(readVenueLine(model!, 30.5, "OVER").flag).toBe("none");
  });
});

describe("venue lines beyond what the books posted", () => {
  // Tory Horton receiving yards, 2026-10-15: books at 2.5-6.5, Underdog's
  // alternate Under 14.5 at 1.30x read 85% and showed green.
  const { model } = buildConsensus("Receiving Yards", [
    { book: "draftkings", line: 2.5, over: -112, under: -112 },
    { book: "fanduel", line: 3.5, over: -113, under: -113 },
    { book: "betonlineag", line: 3.5, over: -123, under: -104 },
    { book: "betmgm", line: 2.5, over: -145, under: 105 },
    { book: "espnbet", line: 6.5, over: 115, under: -150 },
    { book: "hardrockbet", line: 2.5, over: -120, under: -110 },
  ]);

  it("records the range of lines the books used", () => {
    expect(model!.minLine).toBe(2.5);
    expect(model!.maxLine).toBe(6.5);
  });

  it("treats Underdog's alternate 14.5 as unpriced, and calls it neither soft nor tough", () => {
    const read = readVenueLine(model!, 14.5, "UNDER");
    expect(read.priced).toBe(false);
    expect(read.flag).toBe("none");
  });

  it("still prices a line one point past the range — the 1-yard soft lines", () => {
    expect(readVenueLine(model!, 7.5, "UNDER").priced).toBe(true);
    expect(readVenueLine(model!, 1.5, "OVER").priced).toBe(true);
    expect(readVenueLine(model!, 8.5, "UNDER").priced).toBe(false);
  });
});

describe("underdogPricesLookReal", () => {
  it("reads one price repeated on every quote as the placeholder", () => {
    expect(underdogPricesLookReal([
      { book: "underdog", over: -137, under: -137 },
      { book: "underdog", over: -137, under: -137 },
      { book: "fanduel", over: -110, under: -120 },
    ])).toBe(false);
  });

  it("reads varied prices as possibly real payouts", () => {
    expect(underdogPricesLookReal([
      { book: "underdog", over: -179, under: -120 },
      { book: "underdog", over: -137, under: -137 },
    ])).toBe(true);
  });

  it("says nothing when Underdog isn't in the feed", () => {
    expect(underdogPricesLookReal([{ book: "draftkings", over: -110, under: -110 }])).toBeNull();
  });
});

describe("PrizePicks 5-Flex vs 5-Power break-even", () => {
  it("matches the exact 5-Pick Flex binomial break-even (10x/2x/0.4x → 54.25%)", () => {
    const p = PRIZEPICKS_FIVE_FLEX_BAR;
    const ev = 10 * p ** 5 + 5 * 2 * p ** 4 * (1 - p) + 10 * 0.4 * p ** 3 * (1 - p) ** 2 - 1;
    expect(ev).toBeCloseTo(0, 6);
    expect(PRIZEPICKS_FIVE_FLEX_BAR).toBeLessThan(PRIZEPICKS_LEG_BAR);
  });

  it("identifies a 55.6% prop as +EV for 5-Flex (+2.5%) while marginal for 5-Power (+1.2%)", () => {
    const read = {
      line: 4,
      lineGap: 0.5,
      probAtVenue: 0.556,
      probAtReference: 0.5,
      flag: "soft" as const,
      priced: true,
      reliable: true,
      source: "CURVE" as const,
      exactLineGroups: 0,
      pPush: 0.15,
    };
    expect(valueVerdict(prizePicksFlexValue(read))).toBe("edge");
    expect(valueVerdict(prizePicksValue(read))).toBe("break-even");
  });
});
