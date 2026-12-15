import { describe, expect, it } from "vitest";
import {
  pickLineLabel,
  moneylinePayout,
  playedLine,
  prizePicksFlexMaxMultiplier,
  settleParlay,
  settlementWrites,
  settleProp,
  settleSingle,
  settleTeamMoneyline,
  settleTeamResult,
} from "./settlement";

describe("settleProp", () => {
  it("settles OVER correctly", () => {
    expect(settleProp(25.5, "OVER", 27)).toBe("hit");
    expect(settleProp(25.5, "OVER", 24)).toBe("miss");
  });
  it("settles UNDER correctly", () => {
    expect(settleProp(25.5, "UNDER", 24)).toBe("hit");
    expect(settleProp(25.5, "UNDER", 27)).toBe("miss");
  });
  it("returns push on an exact line and pending when unknown", () => {
    expect(settleProp(25, "OVER", 25)).toBe("push");
    expect(settleProp(25, "OVER", null)).toBe("pending");
  });
});

describe("settleSingle", () => {
  it("computes even-money win/loss", () => {
    expect(settleSingle(5, "hit")).toMatchObject({ payout: 10, profitLoss: 5, status: "won" });
    expect(settleSingle(5, "miss")).toMatchObject({ payout: 0, profitLoss: -5, status: "lost" });
  });
  it("honors a payout multiplier", () => {
    expect(settleSingle(5, "hit", 1.5)).toMatchObject({ payout: 7.5, profitLoss: 2.5 });
  });
  it("returns stake on push/void", () => {
    expect(settleSingle(5, "push")).toMatchObject({ profitLoss: 0, status: "push" });
    expect(settleSingle(5, "void")).toMatchObject({ profitLoss: 0, status: "void" });
  });
});

describe("settleParlay", () => {
  it("pays stake * multiplier when all legs hit", () => {
    expect(settleParlay(5, 10, ["hit", "hit", "hit"])).toEqual({ status: "won", payout: 50, profitLoss: 45, rule: "all_hit" });
  });
  it("loses the stake if any leg misses", () => {
    expect(settleParlay(5, 10, ["hit", "miss", "hit"])).toEqual({ status: "lost", payout: 0, profitLoss: -5, rule: "loss" });
  });
  it("stays pending until all legs decided", () => {
    expect(settleParlay(5, 10, ["hit", "pending"]).status).toBe("pending");
    expect(settleParlay(5, 10, []).status).toBe("pending");
  });
  it("refunds a 2-pick entry with a void or push leg, whatever the other leg did", () => {
    for (const other of ["miss", "hit"] as const) {
      expect(settleParlay(3, 3.5, ["void", other])).toEqual({ status: "void", payout: 3, profitLoss: 0, rule: "refund_under_two_legs" });
    }
    expect(settleParlay(3, 3.5, ["hit", "push"]).status).toBe("void");
  });
  it("refunds a 3-pick entry left with one leg after two voids, even if that leg hit or missed", () => {
    for (const last of ["hit", "miss"] as const) {
      expect(settleParlay(3, 6.5, ["void", "void", last])).toMatchObject({ status: "void", payout: 3, profitLoss: 0, rule: "refund_under_two_legs" });
    }
  });
  it("refunds a 3-pick entry whose remaining legs are all from one team", () => {
    const r = settleParlay(3, 6.5, [
      { status: "hit", team: "24" },
      { status: "hit", team: "24" },
      { status: "void", team: "12" },
    ]);
    expect(r).toEqual({ status: "void", payout: 3, profitLoss: 0, rule: "refund_single_team" });
  });
  it("never refunds on team grounds when a remaining leg's team is unknown", () => {
    expect(settleParlay(3, 6.5, [{ status: "hit", team: "24" }, { status: "hit", team: null }, { status: "void", team: "12" }]).rule).toBe("reduced_needs_payout");
  });
  it("still loses a 3-pick entry with a void leg and a miss", () => {
    expect(settleParlay(5, 6, ["void", "miss", "hit"]).status).toBe("lost");
  });
  it("does not fabricate a reduced payout: a void with every other leg hit waits for the confirmed payout", () => {
    // Unequal payout tags (1.71 x 2.10 x 1.87 = 6.71): the old geometric mean
    // paid 6.71^(2/3) = 3.56x, which is neither leg pair's product.
    const r = settleParlay(3, 6.71, [{ status: "hit", team: "1" }, { status: "hit", team: "2" }, { status: "void", team: "3" }]);
    expect(r).toEqual({ status: "provisional_reduced", payout: null, profitLoss: null, rule: "reduced_needs_payout" });
    expect(settleParlay(3, 6.71, ["hit", "hit", "void"], { confirmedPayout: 10.77 })).toEqual({
      status: "won", payout: 10.77, profitLoss: 7.77, rule: "reduced_confirmed",
    });
  });
  it("treats an integer-line tie as a removed leg", () => {
    // Receptions OVER 3 with exactly 3 catches is a push, which removes the leg.
    const leg = settleProp(3, "OVER", 3);
    expect(leg).toBe("push");
    expect(settleParlay(3, 3.5, ["hit", leg]).rule).toBe("refund_under_two_legs");
    expect(settleParlay(3, 6.5, ["hit", "hit", leg]).rule).toBe("reduced_needs_payout");
  });
  it("is a pure function: settling the same slip again gives the same result", () => {
    const legs = ["hit", "miss"] as const;
    expect(settleParlay(3, 3.08, [...legs])).toEqual(settleParlay(3, 3.08, [...legs]));
  });
});

describe("settleParlay on the supplied Underdog receipts", () => {
  it("2026-11-29 Restrepo U4.5 (miss) / Montgomery O6.5 (hit), 3.08x, $3 → lost, nothing returned", () => {
    expect(settleParlay(3, 3.08, ["miss", "hit"])).toEqual({ status: "lost", payout: 0, profitLoss: -3, rule: "loss" });
  });
  it("2026-11-15 Moreau O9.5 (0) / Herbert O44.5 (7), 24.75x, $3 → lost, nothing returned", () => {
    // Leg modifiers are unknown (null) and play no part in a loss.
    expect(settleParlay(3, 24.75, [settleProp(9.5, "OVER", 0), settleProp(44.5, "OVER", 7)])).toEqual({
      status: "lost", payout: 0, profitLoss: -3, rule: "loss",
    });
  });
  it("2026-10-25 Hill U29.5 (33, miss) / Dillon O9.5 (void), 3.5x, $3 → refunded $3", () => {
    expect(settleParlay(3, 3.5, [settleProp(29.5, "UNDER", 33), "void"])).toEqual({
      status: "void", payout: 3, profitLoss: 0, rule: "refund_under_two_legs",
    });
  });
});

describe("settlementWrites", () => {
  it("keeps a provisional slip's bankroll entry pending, out of P/L", () => {
    const w = settlementWrites(settleParlay(3, 6.5, ["hit", "hit", "void"]));
    expect(w.parlay).toEqual({ status: "provisional_reduced", actualPayout: null, profitLoss: null, settlementRule: "reduced_needs_payout" });
    expect(w.entry).toEqual({ status: "pending", payout: 0, profitLoss: 0 });
  });
  it("writes a refund as void with the stake returned", () => {
    expect(settlementWrites(settleParlay(3, 3.5, ["void", "miss"])).entry).toEqual({ status: "void", payout: 3, profitLoss: 0 });
  });
});

describe("moneyline", () => {
  it("computes profit from American odds", () => {
    expect(moneylinePayout(10, 150)).toBeCloseTo(15, 5); // +150 → $15 on $10
    expect(moneylinePayout(10, -200)).toBeCloseTo(5, 5); // -200 → $5 on $10
  });

  it("settles a team moneyline win/loss/push", () => {
    expect(settleTeamMoneyline(5, 200, "win")).toMatchObject({ profitLoss: 10, status: "won" });
    expect(settleTeamMoneyline(5, -150, "loss")).toMatchObject({ profitLoss: -5, status: "lost" });
    expect(settleTeamMoneyline(5, -150, "push")).toMatchObject({ profitLoss: 0, status: "push" });
  });

  it("grades team result vs the recommended side", () => {
    expect(settleTeamResult("HOME", "HOME")).toBe("win");
    expect(settleTeamResult("HOME", "AWAY")).toBe("loss");
    expect(settleTeamResult("AWAY", "DRAW")).toBe("loss");
    expect(settleTeamResult("HOME", null)).toBe("pending");
  });
});

describe("playedLine", () => {
  it("grades against the Underdog line when one was entered", () => {
    // Henry, 2026-09-27: books 105.5, Underdog 106.5. A 106 would have been a
    // hit at the books' line and a miss at the line actually played.
    expect(playedLine(105.5, 106.5)).toBe(106.5);
    expect(settleProp(playedLine(105.5, 106.5), "OVER", 106)).toBe("miss");
    expect(settleProp(105.5, "OVER", 106)).toBe("hit");
  });

  it("falls back to the books' line when none was entered", () => {
    expect(playedLine(89, null)).toBe(89);
    expect(playedLine(89, undefined)).toBe(89);
  });
});

describe("pickLineLabel", () => {
  it("shows the line played, with the books' line beside it when they differ — Kimani Vidal 2026-11-01", () => {
    const vidal = { line: 22.5, underdogLine: 24.5 };
    expect(pickLineLabel(vidal)).toEqual({ played: 24.5, books: 22.5 });
    expect(settleProp(pickLineLabel(vidal).played, "UNDER", 23)).toBe("hit");
  });
  it("shows only the books' line when no Underdog line is known, or they match", () => {
    expect(pickLineLabel({ line: 22.5, underdogLine: null })).toEqual({ played: 22.5, books: null });
    expect(pickLineLabel({ line: 22.5, underdogLine: 22.5 })).toEqual({ played: 22.5, books: null });
  });
});

describe("settleParlay in prizepicks_flex mode", () => {
  const flex = (stake: number, legs: ("hit" | "miss" | "push" | "void" | "pending")[], mult?: number) =>
    settleParlay(stake, mult ?? prizePicksFlexMaxMultiplier(legs.length), legs, { payoutMode: "prizepicks_flex" });

  it("pays official 5-Pick Flex tiers: 5/5 = 10x, 4/5 = 2x, 3/5 = 0.4x partial, 2/5 = 0x", () => {
    expect(flex(5, ["hit", "hit", "hit", "hit", "hit"])).toEqual({
      status: "won", payout: 50, profitLoss: 45, rule: "prizepicks_flex_win",
    });
    expect(flex(5, ["hit", "hit", "hit", "hit", "miss"])).toEqual({
      status: "won", payout: 10, profitLoss: 5, rule: "prizepicks_flex_win",
    });
    expect(flex(5, ["hit", "hit", "hit", "miss", "miss"])).toEqual({
      status: "lost", payout: 2, profitLoss: -3, rule: "prizepicks_flex_partial",
    });
    expect(flex(5, ["hit", "hit", "miss", "miss", "miss"])).toEqual({
      status: "lost", payout: 0, profitLoss: -5, rule: "prizepicks_flex_loss",
    });
  });

  it("reverts a 5-Flex with 1 push down to 4-Flex (4/4 = 6x, 3/4 = 1.5x)", () => {
    expect(flex(5, ["hit", "hit", "hit", "hit", "push"])).toEqual({
      status: "won", payout: 30, profitLoss: 25, rule: "prizepicks_flex_win",
    });
    expect(flex(5, ["hit", "hit", "hit", "miss", "push"])).toEqual({
      status: "won", payout: 7.5, profitLoss: 2.5, rule: "prizepicks_flex_win",
    });
  });

  it("pays official 6-Pick Flex tiers and refunds if pushes drop active legs under 2", () => {
    expect(flex(5, ["hit", "hit", "hit", "hit", "hit", "hit"])).toEqual({
      status: "won", payout: 125, profitLoss: 120, rule: "prizepicks_flex_win",
    });
    expect(flex(5, ["hit", "push", "push", "void", "void"])).toEqual({
      status: "void", payout: 5, profitLoss: 0, rule: "refund_under_two_legs",
    });
  });

  it("honors a receipt-verified confirmedPayout on a reverted PrizePicks Flex slip (2026-12-07: $5 -> $6.25)", () => {
    expect(
      settleParlay(5, 10, ["hit", "hit", "hit", "miss", "push"], {
        payoutMode: "prizepicks_flex",
        confirmedPayout: 6.25,
      }),
    ).toEqual({
      status: "won", payout: 6.25, profitLoss: 1.25, rule: "reduced_confirmed",
    });
  });
});
