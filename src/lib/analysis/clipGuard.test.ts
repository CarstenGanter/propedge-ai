import { describe, expect, it } from "vitest";
import { slipEconomics } from "./pickemMath";
import { clipRecord, isClippedPick, MIN_PROB } from "./probabilityModel";
import { isRecommended } from "./entryIntent";

// 2026-11-15, 24.75x: Herbert Over 44.5 Rush+Rec (books 16.4%, the model
// floored at 0.33) and Moreau Over 9.5 Rec (35.5%). Both missed.
const HERBERT_RAW = 0.164;
const MOREAU = 0.355;

describe("F-10: a clipped longshot can never manufacture positive EV", () => {
  it("unguarded, the 0.33 floor made the 24.75x slip look like +190% EV", () => {
    const naive = slipEconomics(24.75, [MIN_PROB, MOREAU]);
    expect(naive.ev!).toBeCloseTo(24.75 * 0.33 * 0.355 - 1, 6); // +1.90
    expect(naive.verdict).toBe("positive");
  });

  it("with the leg flagged as clipped the slip is unpriceable: no EV, no verdict, not recommended", () => {
    const e = slipEconomics(24.75, [MIN_PROB, MOREAU], { legPricing: [{ clipped: true }, { clipped: false }] });
    expect(e.ev).toBeNull();
    expect(e.verdict).toBe("unpriceable");
    expect(e.unpriceableReason).toContain("leg 1");
    expect(isRecommended(e, "books")).toBe(false);
  });

  it("on the books' numbers, a leg beyond their posted lines (44.5 against books at 15.5) is unpriceable too", () => {
    const e = slipEconomics(24.75, [HERBERT_RAW, MOREAU], { legPricing: [{ priced: false }, { priced: true }] });
    expect(e.verdict).toBe("unpriceable");
  });

  it("legs that are priced keep their EV", () => {
    const e = slipEconomics(3.5, [0.56, 0.55], { legPricing: [{ clipped: false }, { clipped: false }] });
    expect(e.ev!).toBeCloseTo(3.5 * 0.56 * 0.55 - 1, 6);
  });
});

describe("the clip is recorded, raw and clipped", () => {
  it("clipRecord keeps the raw probability and says whether the clip moved it", () => {
    expect(clipRecord({ modelProbability: 0.33, modelRawProbability: HERBERT_RAW })).toEqual({ rawProb: HERBERT_RAW, probClipped: true });
    expect(clipRecord({ modelProbability: 0.55, modelRawProbability: 0.55 })).toEqual({ rawProb: 0.55, probClipped: false });
    expect(clipRecord({ modelProbability: null, modelRawProbability: null })).toEqual({ rawProb: null, probClipped: null });
  });

  it("a pick scored before the flag existed is treated as clipped when its score sits on a bound", () => {
    expect(isClippedPick({ probClipped: null, confidenceScore: 33, scoringProfile: "distribution" })).toBe(true);
    expect(isClippedPick({ probClipped: null, confidenceScore: 70, scoringProfile: "distribution" })).toBe(true);
    expect(isClippedPick({ probClipped: null, confidenceScore: 55, scoringProfile: "distribution" })).toBe(false);
    expect(isClippedPick({ probClipped: false, confidenceScore: 33, scoringProfile: "distribution" })).toBe(false);
    expect(isClippedPick({ probClipped: null, confidenceScore: 72, scoringProfile: "balanced" })).toBe(false);
  });
});
