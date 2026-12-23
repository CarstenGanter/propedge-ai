import { describe, expect, it } from "vitest";
import { halfLineBracket } from "./halfLineBracket";
import { devig, type RawQuote } from "./marketConsensus";

const at = Date.parse("2026-12-22T23:00:00Z");
const fresh = "2026-12-22T22:55:00Z";
const q = (book: string, line: number, over: number, under: number, lastUpdate = fresh): RawQuote => ({ book, line, over, under, lastUpdate });

describe("halfLineBracket — a whole-number line priced from the half-lines either side", () => {
  it("takes P(over 4) from Over 4.5, P(under 4) from Under 3.5, and the tie from the gap", () => {
    const quotes = [q("fanduel", 3.5, -160, 130), q("betmgm", 3.5, -160, 130), q("draftkings", 4.5, 120, -150), q("espnbet", 4.5, 120, -150)];
    const r = halfLineBracket(quotes, 4, at)!;
    const over = devig(120, -150);
    const under = 1 - devig(-160, 130);
    expect(r.pPush).toBeCloseTo(1 - over - under, 6);
    expect(r.pOverGraded).toBeCloseTo(over / (over + under), 6);
    expect(r.minGroups).toBe(2);
    expect(r.reliable).toBe(true);
  });

  it("is null for a half-line, or when only one side of the whole number was posted", () => {
    const quotes = [q("fanduel", 3.5, -110, -110), q("betmgm", 3.5, -110, -110), q("draftkings", 3.5, -110, -110)];
    expect(halfLineBracket(quotes, 4, at)).toBeNull();
    expect(halfLineBracket([...quotes, q("bovada", 4.5, 130, -160)], 3.5, at)).toBeNull();
  });

  it("needs three independent books across the two lines — Kambi skins count once", () => {
    const two = [q("fanduel", 3.5, -160, 130), q("draftkings", 4.5, 120, -150)];
    expect(halfLineBracket(two, 4, at)!.reliable).toBe(false);
    const kambi = [q("betrivers", 3.5, -160, 130), q("ballybet", 3.5, -162, 132), q("betparx", 4.5, 120, -150), q("fanduel", 4.5, 122, -152)];
    expect(halfLineBracket(kambi, 4, at)!.reliable).toBe(false);
  });

  it("ignores stale quotes, quotes after the decision, one-sided quotes and pick'em sites", () => {
    const low = [q("fanduel", 3.5, -160, 130), q("betmgm", 3.5, -160, 130)];
    expect(halfLineBracket([...low, q("draftkings", 4.5, 120, -150, "2026-12-22T12:00:00Z")], 4, at)).toBeNull();
    expect(halfLineBracket([...low, q("draftkings", 4.5, 120, -150, "2026-12-22T23:30:00Z")], 4, at)).toBeNull();
    expect(halfLineBracket([...low, { ...q("draftkings", 4.5, 120, -150), under: null }], 4, at)).toBeNull();
    expect(halfLineBracket([...low, q("underdog", 4.5, -137, -137)], 4, at)).toBeNull();
  });

  it("is unreliable when books at one half-line disagree by more than 10 points", () => {
    const quotes = [q("fanduel", 3.5, -200, 160), q("betmgm", 3.5, 110, -140), q("draftkings", 4.5, 150, -185)];
    expect(halfLineBracket(quotes, 4, at)!.reliable).toBe(false);
  });

  it("never returns a negative tie chance when the two half-lines contradict each other", () => {
    const quotes = [q("fanduel", 3.5, 120, -150), q("betmgm", 3.5, 120, -150), q("draftkings", 4.5, -120, -110)];
    const r = halfLineBracket(quotes, 4, at)!;
    expect(r.pPush).toBeGreaterThanOrEqual(0);
    expect(r.pOverGraded).toBeGreaterThan(0);
    expect(r.pOverGraded).toBeLessThan(1);
    // Contradictory prices are noise, not an edge.
    expect(r.reliable).toBe(false);
  });
});
