import { describe, expect, it } from "vitest";
import {
  boardRank,
  boardTier,
  boardVerdict,
  CURVE_PRICE_LABEL,
  isEnteredPayout,
  lineRelation,
  breakEvenPerLeg,
  compareSlipSizes,
  entryMultiplier,
  jointHitProbability,
  pickBreakEven,
  pickValue,
  STANDARD_PICK_PAYOUT,
  marginalLegRequirement,
  slipEconomics,
} from "./pickemMath";

describe("boardVerdict", () => {
  it("is unpriced, never green, when Underdog's payout wasn't entered", () => {
    expect(boardVerdict({ books: 0.6, payout: null })).toBe("unpriced");
    expect(boardVerdict({ books: 0.6, payout: undefined, reliable: true, priced: true })).toBe("unpriced");
    expect(boardVerdict({ books: 0.6, payout: 0 })).toBe("unpriced");
  });
  it("judges an entered payout against the margin", () => {
    expect(boardVerdict({ books: 0.55, payout: 1.86 })).toBe("edge"); // 1.023
    expect(boardVerdict({ books: 0.54, payout: 1.86 })).toBe("break-even"); // 1.004
    expect(boardVerdict({ books: 0.533, payout: 1.86 })).toBe("negative"); // 0.991
  });
  it("is thin on too few books or a line beyond theirs", () => {
    expect(boardVerdict({ books: 0.7, payout: 1.87, reliable: false })).toBe("thin");
    expect(boardVerdict({ books: 0.7, payout: 1.87, priced: false })).toBe("thin");
  });
  it("has no verdict without a books' price", () => {
    expect(boardVerdict({ books: null, payout: 1.87 })).toBeNull();
  });
});

describe("breakEvenPerLeg", () => {
  it("matches the known standard-payout bars", () => {
    expect(breakEvenPerLeg(3, 2)! * 100).toBeCloseTo(57.7, 1);
    expect(breakEvenPerLeg(6, 3)! * 100).toBeCloseTo(55.0, 1);
    expect(breakEvenPerLeg(10, 4)! * 100).toBeCloseTo(56.2, 1);
    expect(breakEvenPerLeg(20, 5)! * 100).toBeCloseTo(54.9, 1);
  });

  it("tracks a discounted or boosted multiplier", () => {
    expect(breakEvenPerLeg(5.85, 3)! * 100).toBeCloseTo(55.5, 1); // a real observed payout
    expect(breakEvenPerLeg(7.2, 3)! * 100).toBeCloseTo(51.8, 1); // boosted
  });

  it("rejects nonsense", () => {
    expect(breakEvenPerLeg(0, 3)).toBeNull();
    expect(breakEvenPerLeg(-2, 3)).toBeNull();
    expect(breakEvenPerLeg(6, 0)).toBeNull();
    expect(breakEvenPerLeg(Number.NaN, 3)).toBeNull();
  });
});

describe("slipEconomics", () => {
  it("computes EV as multiplier × P(all) − 1", () => {
    const e = slipEconomics(6, [0.6, 0.6, 0.6]);
    expect(e.modelPAll).toBeCloseTo(0.216, 6);
    expect(e.ev).toBeCloseTo(0.296, 3);
    expect(e.verdict).toBe("positive");
  });

  it("is exactly break-even when every leg sits on the bar", () => {
    const be = breakEvenPerLeg(6, 3)!;
    const e = slipEconomics(6, [be, be, be]);
    expect(e.ev).toBeCloseTo(0, 9);
    expect(e.verdict).toBe("marginal");
    expect(e.cushion).toBeCloseTo(0, 9);
  });

  it("reports a negative verdict below the bar", () => {
    expect(slipEconomics(3, [0.54, 0.54]).verdict).toBe("negative");
    expect(slipEconomics(3, [0.54, 0.54]).ev).toBeLessThan(0);
  });

  it("exposes the cushion over break-even in per-leg terms", () => {
    const e = slipEconomics(6, [0.6, 0.6, 0.6]);
    expect(e.modelPerLeg).toBeCloseTo(0.6, 9);
    expect(e.cushion).toBeCloseTo(0.6 - breakEvenPerLeg(6, 3)!, 9);
  });

  it("handles unequal legs via the geometric mean", () => {
    const e = slipEconomics(6, [0.7, 0.5, 0.6]);
    expect(e.modelPAll).toBeCloseTo(0.21, 6);
    expect(e.modelPerLeg).toBeCloseTo(Math.pow(0.21, 1 / 3), 9);
  });

  it("records each leg's probability source, model-blended unless told otherwise", () => {
    expect(slipEconomics(6, [0.6, 0.6]).probabilitySources).toEqual(["MODEL_BLENDED", "MODEL_BLENDED"]);
    const e = slipEconomics(6, [0.6, 0.6], { legSources: ["EXACT_LINE_CONSENSUS", "CURVE_TRANSLATED"] });
    expect(e.probabilitySources).toEqual(["EXACT_LINE_CONSENSUS", "CURVE_TRANSLATED"]);
    expect(e.allExactLine).toBe(false);
  });

  it("marks an implausible per-leg edge as overconfident", () => {
    // 66% per leg is what the current uncalibrated confidence produces; prop
    // markets do not hand out edges that size.
    expect(slipEconomics(6, [0.66, 0.66, 0.66]).overconfident).toBe(true);
    expect(slipEconomics(6, [0.58, 0.58, 0.58]).overconfident).toBe(false);
  });

  it("waives the ceiling only for the books' own exact-line prices, never for a curve translation or the model", () => {
    expect(slipEconomics(6, [0.66, 0.66], { legSources: ["EXACT_LINE_CONSENSUS", "EXACT_LINE_CONSENSUS"] }).overconfident).toBe(false);
    expect(slipEconomics(6, [0.66, 0.66], { legSources: ["EXACT_LINE_CONSENSUS", "CURVE_TRANSLATED"] }).overconfident).toBe(true);
    expect(slipEconomics(6, [0.66, 0.66], { legSources: ["MODEL_BLENDED", "MODEL_BLENDED"] }).overconfident).toBe(true);
  });

  it("degrades safely on a zero or missing multiplier", () => {
    const e = slipEconomics(0, [0.6, 0.6]);
    expect(e.ev).toBe(-1);
    expect(e.breakEvenPerLeg).toBeNull();
    expect(e.verdict).toBe("negative");
  });
});

describe("marginalLegRequirement", () => {
  it("shows the fourth leg is the expensive one at standard payouts", () => {
    expect(marginalLegRequirement(3, 6)).toBeCloseTo(0.5, 6); // 2 → 3
    expect(marginalLegRequirement(6, 10)).toBeCloseTo(0.6, 6); // 3 → 4
    expect(marginalLegRequirement(10, 20)).toBeCloseTo(0.5, 6); // 4 → 5
  });

  it("moves with a boosted ladder", () => {
    expect(marginalLegRequirement(6, 12)).toBeCloseTo(0.5, 6);
  });
});

describe("compareSlipSizes", () => {
  const STANDARD = { 2: 3, 3: 6, 4: 10, 5: 20 };

  it("computes the per-leg bar for each size", () => {
    const rows = compareSlipSizes(STANDARD);
    expect(rows.map((r) => r.size)).toEqual([2, 3, 4, 5]);
    expect(rows[0].breakEvenPerLeg).toBeCloseTo(0.5774, 4); // 3^(-1/2)
    expect(rows[1].breakEvenPerLeg).toBeCloseTo(0.5503, 4); // 6^(-1/3)
    expect(rows[2].breakEvenPerLeg).toBeCloseTo(0.5623, 4); // 10^(-1/4)
    expect(rows[3].breakEvenPerLeg).toBeCloseTo(0.5493, 4); // 20^(-1/5)
  });

  it("flags the 4-leg tier as dominated — the bar does not fall monotonically", () => {
    const rows = compareSlipSizes(STANDARD);
    const four = rows.find((r) => r.size === 4)!;
    // 5-leg has the lowest bar of all, so it is what dominates the 4-leg tier.
    expect(four.dominatedBy).toBe(5);
    // The 2-leg tier is the most expensive of all and is dominated too.
    expect(rows.find((r) => r.size === 2)!.dominatedBy).toBe(5);
    // Nothing dominates the cheapest size.
    expect(rows.find((r) => r.size === 5)!.dominatedBy).toBeNull();
  });

  it("re-ranks when the multipliers change rather than hardcoding a rule", () => {
    // If the 4-leg tier paid 16x it would beat every other size.
    const rows = compareSlipSizes({ 2: 3, 3: 6, 4: 16, 5: 20 });
    expect(rows.find((r) => r.size === 4)!.dominatedBy).toBeNull();
    expect(rows.find((r) => r.size === 3)!.dominatedBy).toBe(4);
  });

  it("ignores unusable multipliers", () => {
    expect(compareSlipSizes({ 1: 2, 2: 0, 3: 6 }).map((r) => r.size)).toEqual([3]);
  });
});

describe("jointHitProbability", () => {
  it("equals the independent product when nothing is correlated", () => {
    expect(jointHitProbability([0.6, 0.55, 0.5])).toBeCloseTo(0.6 * 0.55 * 0.5, 10);
    expect(jointHitProbability([0.6, 0.55], [{ i: 0, j: 1, rho: 0 }])).toBeCloseTo(0.33, 10);
  });

  it("raises P(all hit) when legs are positively correlated", () => {
    const independent = 0.56 * 0.56;
    const correlated = jointHitProbability([0.56, 0.56], [{ i: 0, j: 1, rho: 0.3 }]);
    expect(correlated).toBeGreaterThan(independent);
    // Worked example from the research: two 56% legs at rho=0.3 clear the 3x
    // break-even (1/3) that the same legs miss when treated as independent.
    expect(independent).toBeLessThan(1 / 3);
    expect(correlated).toBeGreaterThan(1 / 3);
  });

  it("is monotonic in rho and lowers P(all) when negatively correlated", () => {
    const at = (rho: number) => jointHitProbability([0.55, 0.6], [{ i: 0, j: 1, rho }]);
    expect(at(-0.3)).toBeLessThan(at(0));
    expect(at(0)).toBeLessThan(at(0.3));
    expect(at(0.3)).toBeLessThan(at(0.6));
  });

  it("stays a probability at the extremes", () => {
    expect(jointHitProbability([0.99, 0.99], [{ i: 0, j: 1, rho: 0.95 }])).toBeLessThanOrEqual(1);
    expect(jointHitProbability([0.01, 0.01], [{ i: 0, j: 1, rho: 0.95 }])).toBeGreaterThanOrEqual(0);
  });
});

describe("slipEconomics with correlated legs", () => {
  it("counts the stack's uplift only against Underdog's confirmed total, which already carries its re-pricing", () => {
    const pairs = [{ i: 0, j: 1, rho: 0.3 }];
    const confirmed = slipEconomics(3, [0.56, 0.56], { correlatedPairs: pairs, correlationPriced: true });
    expect(confirmed.correlationUplift).toBeGreaterThan(0);
    // The average leg is unchanged; only the joint probability moves.
    expect(confirmed.rawPerLeg).toBeCloseTo(0.56, 6);
    expect(confirmed.modelPerLeg!).toBeGreaterThan(confirmed.rawPerLeg!);
    expect(confirmed.verdict).toBe("positive");
  });

  it("F-11: against an estimated multiplier the uplift is shown as potential, never counted, and cannot flip the verdict", () => {
    const pairs = [{ i: 0, j: 1, rho: 0.3 }];
    const estimated = slipEconomics(3, [0.56, 0.56], { correlatedPairs: pairs });
    expect(estimated.correlationUplift).toBe(0);
    expect(estimated.potentialCorrelationUplift).toBeGreaterThan(0);
    expect(estimated.modelPAll).toBeCloseTo(0.56 * 0.56, 12);
    expect(estimated.verdict).toBe("negative");
    expect(estimated.verdict).toBe(slipEconomics(3, [0.56, 0.56]).verdict);
  });

  it("does not let correlation trip the overconfidence guard", () => {
    // Legs are individually plausible; the uplift must not read as overconfidence.
    const econ = slipEconomics(6, [0.6, 0.6, 0.6], { correlatedPairs: [{ i: 0, j: 1, rho: 0.3 }] });
    expect(econ.overconfident).toBe(false);
    // A genuinely implausible per-leg claim still trips it.
    expect(slipEconomics(6, [0.7, 0.7, 0.7]).overconfident).toBe(true);
  });
});

describe("per-pick payouts", () => {
  it("prices an entry as the product of each pick's payout", () => {
    // The user's real 2026-09-27 SNF slip: shown as 5.61x after a small same-game trim.
    expect(entryMultiplier([1.71, 1.78, 1.87])).toBeCloseTo(5.692, 3);
    // Three standard picks: shown as 6.5x.
    expect(entryMultiplier([null, null, null])).toBeCloseTo(6.54, 2);
  });

  it("treats missing or nonsense payouts as a standard pick", () => {
    expect(entryMultiplier([null, undefined, 0, -1, Number.NaN])).toBeCloseTo(STANDARD_PICK_PAYOUT ** 5, 6);
  });

  it("sets each pick's bar at one over its payout", () => {
    expect(pickBreakEven(1.71)).toBeCloseTo(0.5848, 4);
    expect(pickBreakEven(1.55)).toBeCloseTo(0.6452, 4); // the Kyren Williams leg that was swapped out
    expect(pickBreakEven(null)).toBeCloseTo(0.5348, 4);
  });

  it("scores a pick by probability times payout, so a likely favourite can still lose value", () => {
    expect(pickValue(0.62, 1.71)).toBeGreaterThan(1); // +EV
    expect(pickValue(0.55, 1.55)).toBeLessThan(1); // likely, but priced too short
  });
});

describe("value margin and staking", () => {
  it("needs 2% over break-even to call an edge", async () => {
    const { valueVerdict } = await import("./pickemMath");
    expect(valueVerdict(1.03)).toBe("edge");
    expect(valueVerdict(1.02)).toBe("edge");
    expect(valueVerdict(1.01)).toBe("break-even");
    expect(valueVerdict(1.0)).toBe("break-even"); // Parkinson on 2026-09-27
    expect(valueVerdict(0.94)).toBe("negative");
  });

  it("sizes a quarter of Kelly, and nothing without an edge", async () => {
    const { quarterKelly } = await import("./pickemMath");
    // 3-leg at 6.5x, 56% a leg: P(all) = 0.1756; full Kelly ≈ 2.6%.
    expect(quarterKelly(6.5, 0.56 ** 3)).toBeCloseTo(0.0065, 3);
    expect(quarterKelly(6.5, 0.5 ** 3)).toBe(0);
    expect(quarterKelly(1, 0.9)).toBe(0);
  });
});

describe("isEnteredPayout", () => {
  it("takes absolute per-pick payouts above 1, including real favourites", () => {
    expect(isEnteredPayout(1.08)).toBe(true); // Holani U39.5, 2026-10-15
    expect(isEnteredPayout(7.85)).toBe(true);
  });
  it("rejects 1.0 or less — a relative multiplier typed into the absolute field", () => {
    expect(isEnteredPayout(1)).toBe(false); // Jordan Love, 2026-10-29
    expect(isEnteredPayout(0.85)).toBe(false);
    expect(isEnteredPayout(null)).toBe(false);
  });
});

describe("lineRelation", () => {
  it("reads softer and tougher for the side being played", () => {
    expect(lineRelation("OVER", 39.5, 40.5)).toBe("softer");
    expect(lineRelation("OVER", 41.5, 40.5)).toBe("tougher");
    expect(lineRelation("UNDER", 41.5, 40.5)).toBe("softer");
    expect(lineRelation("UNDER", 39.5, 40.5)).toBe("tougher");
    expect(lineRelation("UNDER", 40.5, 40.5)).toBe("same");
  });
});

describe("boardTier", () => {
  const base = { reliable: true, priced: true, source: "EXACT_LINE" as const, direction: "OVER" as const, booksLine: 40.5, underdogLine: 40.5 };

  it("is playable only at an entered payout the books beat by the margin", () => {
    expect(boardTier({ ...base, books: 0.56, payout: 1.87 }).tier).toBe("playable"); // 1.047
  });

  it("lets a nerfed payout turn the same price into a pass", () => {
    // 0.85x of a standard pick: 0.85 × 1.87 = 1.59; 0.56 × 1.59 = 0.89.
    const t = boardTier({ ...base, books: 0.56, payout: 1.59 });
    expect(t.tier).toBe("pass");
    expect(t.passWhy).toBe("no edge at the entered payout");
  });

  it("makes an unpriced pick a candidate only when the books clear the standard break-even", () => {
    expect(boardTier({ ...base, books: 0.55, payout: null }).tier).toBe("candidate"); // ≥ 53.5%
    const below = boardTier({ ...base, books: 0.52, payout: null });
    expect(below.tier).toBe("pass");
    expect(below.passWhy).toBe("books below the standard break-even");
  });

  it("never makes a tougher line a candidate before its payout is entered", () => {
    const t = boardTier({ ...base, underdogLine: 42.5, books: 0.6, payout: null });
    expect(t.tier).toBe("pass");
    expect(t.passWhy).toBe("Underdog's line is tougher than the books'");
  });

  it("lets the price decide a tougher line once a payout is entered", () => {
    // A boosted 2.0x on a tougher line still clears the margin: 0.52 × 2.0 = 1.04.
    expect(boardTier({ ...base, underdogLine: 42.5, books: 0.52, payout: 2.0 }).tier).toBe("playable");
    // At the standard price it doesn't: 0.52 × 1.87 = 0.97.
    expect(boardTier({ ...base, underdogLine: 42.5, books: 0.52, payout: 1.87 }).passWhy).toBe("no edge at the entered payout");
  });

  it("passes on a thin price and with no Underdog line", () => {
    expect(boardTier({ ...base, priced: false, books: 0.164, payout: 7.85 }).tier).toBe("pass"); // Herbert O44.5, 2026-11-15
    expect(boardTier({ ...base, reliable: false, books: 0.6, payout: 1.87 }).tier).toBe("pass");
    expect(boardTier({ ...base, underdogLine: null, books: 0.6, payout: 1.87 }).passWhy).toBe("no Underdog line to judge");
  });
});

describe("boardTier on a curve read between the books' posted lines", () => {
  const base = { reliable: true, priced: true, source: "CURVE" as const, direction: "OVER" as const, booksLine: 40.5, underdogLine: 41.5 };

  it("stays a candidate, labelled, even at a payout far past the margin", () => {
    const t = boardTier({ ...base, books: 0.6, payout: 2.5 }); // value 1.5
    expect(t.tier).toBe("candidate");
    expect(t.reason).toContain(CURVE_PRICE_LABEL);
    // The same price at the books' own line is playable.
    expect(boardTier({ ...base, source: "EXACT_LINE", books: 0.6, payout: 2.5 }).tier).toBe("playable");
  });

  it("is labelled as a candidate before its payout is entered, and passes on no edge like any pick", () => {
    // A softer Over (39.5 against the books' 40.5), so only the curve label is at issue.
    const t = boardTier({ ...base, underdogLine: 39.5, books: 0.6, payout: null });
    expect(t.tier).toBe("candidate");
    expect(t.reason).toContain(CURVE_PRICE_LABEL);
    expect(boardTier({ ...base, books: 0.5, payout: 1.87 }).passWhy).toBe("no edge at the entered payout");
  });

  it("is untouched by the extrapolation guard, which still passes a line beyond what the books posted", () => {
    expect(boardTier({ ...base, priced: false, books: 0.6, payout: 2.5 }).tier).toBe("pass");
  });

  it("passes with no current read at all (every quote past the cap), whatever price was stored", () => {
    const t = boardTier({ ...base, source: null, reliable: null, books: 0.6, payout: 2.5 });
    expect(t).toMatchObject({ tier: "pass", passWhy: "no current books' price at this line" });
  });
});

describe("boardRank", () => {
  it("ranks playable by expected value, ahead of every candidate", () => {
    const base = { reliable: true, priced: true, source: "EXACT_LINE" as const, direction: "OVER" as const, booksLine: 40.5, underdogLine: 39.5 };
    const play = boardTier({ ...base, books: 0.56, payout: 1.87 });
    const cand = boardTier({ ...base, books: 0.65, payout: null });
    expect(boardRank(play, 0.56, 1.87)[0]).toBeGreaterThan(boardRank(cand, 0.65, null)[0]);
    expect(boardRank(play, 0.56, 1.87)[1]).toBeCloseTo(0.56 * 1.87 - 1, 9);
    expect(boardRank(cand, 0.65, null)[1]).toBeCloseTo(0.65 - 1 / 1.87, 9);
  });
});
