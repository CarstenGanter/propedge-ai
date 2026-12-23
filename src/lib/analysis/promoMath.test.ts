import { describe, expect, it } from "vitest";
import { PRIZEPICKS_FLEX_PAYOUTS } from "@/lib/settlement";
import { bonusLineupValue, compareProtectedPlayStrategies, compareTacoPairings, evaluateProtectedPlay, TACO_TYPICAL_WIN_PROB } from "./promoMath";

describe("Flex Friday Protected Play", () => {
  it("values a bonus lineup without its entry amount, which a win gives back to PrizePicks", () => {
    expect(bonusLineupValue(0.5)).toBeCloseTo(0.625, 10); // 1/8 chance of 6x - 1x
  });

  it("matches a 5-Flex worked by hand at 50% legs", () => {
    // Of 32 outcomes: 1 pays 10x, 5 pay 2x, 10 pay 0.4x and return 0.6x, 16 pay nothing and return 1x.
    const r = evaluateProtectedPlay({ legProbs: Array(5).fill(0.5), payouts: PRIZEPICKS_FLEX_PAYOUTS[5], bonusValue: 0.625 });
    expect(r.evRaw).toBeCloseTo((10 + 10 + 4) / 32 - 1, 10);
    expect(r.bonusPerDollar).toBeCloseTo((6 + 16) / 32, 10);
    expect(r.evProtected).toBeCloseTo(24 / 32 - 1 + (22 / 32) * 0.625, 10);
    expect(r.pRefundTriggered).toBeCloseTo(26 / 32, 10);
  });

  it("returns nothing extra on a slip that got its entry back", () => {
    const r = evaluateProtectedPlay({ legProbs: [1, 1, 0], payouts: PRIZEPICKS_FLEX_PAYOUTS[3], bonusValue: 0.6 });
    expect(r.pRefundTriggered).toBeCloseTo(0, 4);
    expect(r.evProtected).toBeCloseTo(0, 4);
  });

  it("offers Flex slips only — the promo cannot be used on a Power Play", () => {
    const rows = compareProtectedPlayStrategies({ legProb: 0.51, stake: 10 });
    expect(rows.map((r) => r.label)).toEqual(["3-Pick Flex", "4-Pick Flex", "5-Pick Flex", "6-Pick Flex"]);
    expect(rows.filter((r) => r.best)).toHaveLength(1);
  });

  it("breaks even at the leg rate it states, and below the unprotected bar", () => {
    for (const legs of [5, 6]) {
      const row = compareProtectedPlayStrategies({ legProb: 0.5, stake: 10 }).find((r) => r.legs === legs)!;
      expect(row.breakEvenLeg).toBeLessThan(0.54);
      const there = compareProtectedPlayStrategies({ legProb: row.breakEvenLeg, stake: 10 }).find((r) => r.legs === legs)!;
      expect(there.evProtected).toBeCloseTo(0, 6);
    }
  });
});

describe("Taco pairings", () => {
  it("prices a typical Taco with two coin-flip legs on a 3-Pick Power", () => {
    const power3 = compareTacoPairings({ promoWinProb: TACO_TYPICAL_WIN_PROB, companionWinProb: 0.5, stake: 10 }).find((r) => r.id === "3-power")!;
    expect(power3.ev).toBeCloseTo(6 * 0.69 * 0.25 - 1, 10);
  });
});
