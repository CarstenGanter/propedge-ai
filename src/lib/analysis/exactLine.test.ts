import { describe, expect, it } from "vitest";
import { exactLineProbOver, exactLineRead } from "./exactLine";
import { buildConsensus, consensusProbOver, devig, MAX_QUOTE_AGE_MS, readAtLine, RELIABLE_MIN_GROUPS, type RawQuote } from "./marketConsensus";

const q = (book: string, line: number, over: number | null, under: number | null, lastUpdate?: string): RawQuote => ({ book, line, over, under, lastUpdate });
const T = "Receiving Yards";

describe("exactLineProbOver", () => {
  it("is null when no book posted the line", () => {
    expect(exactLineProbOver(T, [q("draftkings", 44.5, -110, -110)], 45.5)).toBeNull();
  });

  it("reads one book's de-vigged price at its own line", () => {
    expect(exactLineProbOver(T, [q("draftkings", 44.5, -120, -100), q("fanduel", 45.5, -110, -110)], 44.5)).toBeCloseTo(devig(-120, -100));
  });

  it("never counts a pick'em site, a one-sided quote, or juice past the limit", () => {
    const quotes = [q("underdog", 30.5, -137, -137), q("prizepicks", 30.5, -119, -119), q("bovada", 30.5, -110, null), q("draftkings", 30.5, -400, 300)];
    expect(exactLineProbOver(T, quotes, 30.5)).toBeNull();
  });
});

// Three groups at 40.5, one book (caesars) alone at 41.5.
const market = [
  q("fanduel", 40.5, -115, -105),
  q("draftkings", 40.5, -112, -108),
  q("betmgm", 40.5, -110, -110),
  q("williamhill_us", 41.5, -105, -115),
];

describe("production and research read an exact line the same way", () => {
  it("exactLineProbOver is readAtLine on buildConsensus, for every posted line", () => {
    const { model } = buildConsensus(T, market);
    for (const line of [40.5, 41.5]) {
      expect(exactLineProbOver(T, market, line)).toBe(readAtLine(model!, line).pOver);
      expect(exactLineProbOver(T, market, line)).toBe(consensusProbOver(model!, line));
    }
  });
});

describe("an exact line stands on its own books", () => {
  it("one book at a line never inherits the three-group market's reliable label", () => {
    const { model } = buildConsensus(T, market);
    expect(model!.reliable).toBe(true); // the market as a whole: 4 groups, agreeing
    const lone = readAtLine(model!, 41.5);
    expect(lone).toMatchObject({ source: "EXACT_LINE", exactLineGroups: 1, reliable: false });
    const shared = readAtLine(model!, 40.5);
    expect(shared.exactLineGroups).toBeGreaterThanOrEqual(RELIABLE_MIN_GROUPS);
    expect(shared.reliable).toBe(true);
    expect(exactLineRead(T, market, 41.5)?.exactLineGroups).toBe(1);
  });

  it("three groups that disagree at the line by more than the limit are not reliable", () => {
    const split = [q("fanduel", 40.5, -150, 120), q("draftkings", 40.5, 110, -130), q("betmgm", 40.5, -110, -110)];
    const r = exactLineRead(T, split, 40.5)!;
    expect(r.exactLineGroups).toBe(3);
    expect(r.exactLineSpread!).toBeGreaterThan(0.1);
    expect(r.reliable).toBe(false);
  });
});

describe("quotes are judged at the decision time", () => {
  const at = Date.parse("2026-11-29T18:00:00Z");
  const iso = (msBefore: number) => new Date(at - msBefore).toISOString();

  it("drops quotes older than MAX_QUOTE_AGE_MS before the decision, and none left means no price", () => {
    const old = market.map((x) => ({ ...x, lastUpdate: iso(MAX_QUOTE_AGE_MS + 60_000) }));
    expect(buildConsensus(T, old, { asOf: at }).model).toBeNull();
    expect(exactLineProbOver(T, old, 40.5, { asOf: at })).toBeNull();
    // Without a decision time (research at the stored time) they still count.
    expect(buildConsensus(T, old).model).not.toBeNull();
  });

  it("drops a quote made after the decision (no lookahead) and records the oldest age used", () => {
    const quotes = [
      { ...market[0], lastUpdate: iso(30 * 60_000) },
      { ...market[1], lastUpdate: iso(90 * 60_000) },
      { ...market[2], lastUpdate: iso(-60_000) }, // one minute after the decision
      { ...market[3], lastUpdate: iso(10 * 60_000) },
    ];
    const { model, quotes: judged } = buildConsensus(T, quotes, { asOf: at });
    expect(judged.find((x) => x.book === "betmgm")!.status).toBe("after-decision");
    expect(model!.maxQuoteAgeMinutes).toBeCloseTo(90);
    expect(readAtLine(model!, 40.5).exactLineGroups).toBe(2);
  });
});

describe("P(over) never rises with the line", () => {
  it("holds across posted and curve reads, even when books' own prices run the wrong way", () => {
    // fanduel at 40.5 says 44% over; caesars at 42.5 says 58% over — inverted.
    const inverted = [q("fanduel", 40.5, 125, -145), q("draftkings", 41.5, -110, -110), q("williamhill_us", 42.5, -140, 120), q("betmgm", 41.5, -108, -112)];
    const { model } = buildConsensus(T, inverted);
    let prev = Infinity;
    for (let line = 36.5; line <= 46.5; line += 0.5) {
      const p = consensusProbOver(model!, line);
      expect(p).toBeLessThanOrEqual(prev + 1e-12);
      prev = p;
    }
    expect(model!.postedOver!.some((x) => x.monotoneAdjusted)).toBe(true);
  });

  it("leaves already-ordered posted prices exactly as the books priced them", () => {
    const { model } = buildConsensus(T, market);
    expect(model!.postedOver!.every((x) => !x.monotoneAdjusted)).toBe(true);
  });
});
