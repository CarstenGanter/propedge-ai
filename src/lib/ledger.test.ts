import { describe, expect, it } from "vitest";
import type { BankrollRecord } from "@/lib/analytics";
import { canonicalLedger, entryCategory, ledgerViews, LEGACY_UNRESOLVED, MIXED_PROPS } from "./ledger";

const real = (r: Partial<BankrollRecord>): BankrollRecord => ({
  date: "2026-10-01", stake: 3, payout: 0, profitLoss: -3, status: "lost", entryType: "parlay",
  placedReal: true, isDemo: false, ledgerStatus: null, ...r,
});

// Shaped on the 2026-11-30 audit: the headline summed every row (simulated and
// MLB included) to -25.67 while "NFL" showed +6.00 from singles alone, and the
// chart began on an MLB date.
const rows: BankrollRecord[] = [
  real({ date: "2026-07-03", sport: "MLB", propType: "Hits" }), // real MLB slip, lost
  real({ date: "2026-07-04", sport: "MLB", propType: "Moneyline", entryType: "team_parlay" }),
  real({ date: "2026-07-05", sport: "MLB", propType: "Hits", status: "pending", profitLoss: 0, ledgerStatus: LEGACY_UNRESOLVED }),
  real({ date: "2026-09-10", status: "pending", profitLoss: 0, entryType: "single", ledgerStatus: LEGACY_UNRESOLVED }),
  real({ date: "2026-09-13", sport: "NFL", propType: MIXED_PROPS, placedReal: false }), // simulated, lost
  real({ date: "2026-09-14", sport: "NFL", propType: "Receptions", entryType: "single", payout: 6, profitLoss: 3, status: "won" }),
  real({ date: "2026-09-24", sport: "NFL", propType: MIXED_PROPS }),
  real({ date: "2026-10-15", sport: "NFL", propType: MIXED_PROPS, payout: 4.47, profitLoss: 1.47, status: "won" }),
  real({ date: "2026-10-25", sport: "NFL", propType: MIXED_PROPS, payout: 0, profitLoss: 0, status: "void" }),
  real({ date: "2026-11-15", sport: "NFL", propType: "Rush+Rec Yards", stake: 3 }),
];

describe("canonicalLedger", () => {
  it("keeps real, non-demo, resolved entries in the sport being viewed and counts what it leaves out", () => {
    const { entries, excluded } = canonicalLedger(rows, "NFL");
    expect(entries.map((e) => e.date)).toEqual(["2026-09-14", "2026-09-24", "2026-10-15", "2026-10-25", "2026-11-15"]);
    expect(excluded).toEqual({ simulated: 1, demo: 0, legacyUnresolved: 2, otherSport: 2, unknownSport: 0 });
  });

  it("leaves an entry with no sport out of a sport view, but in All", () => {
    const adj = real({ entryType: "manual_adjustment", profitLoss: 5, status: "won" });
    expect(canonicalLedger([adj], "NFL").excluded.unknownSport).toBe(1);
    expect(canonicalLedger([adj], "All").entries).toHaveLength(1);
  });
});

describe("ledgerViews reconciles", () => {
  for (const sport of ["NFL", "All"]) {
    it(`headline P/L = sum of P/L by sport = sum by prop type = the chart's last point (${sport})`, () => {
      const v = ledgerViews(rows, sport, 25);
      const sum = (xs: { profitLoss: number }[]) => Math.round(xs.reduce((s, x) => s + x.profitLoss, 0) * 100) / 100;
      expect(sum(v.bySport)).toBe(v.summary.profitLoss);
      expect(sum(v.byPropType)).toBe(v.summary.profitLoss);
      expect(v.series.at(-1)!.profitLoss).toBe(v.summary.profitLoss);
      expect(v.series.at(-1)!.bankroll).toBe(25 + v.summary.profitLoss);
    });
  }

  it("an NFL view starts on an NFL date and excludes the simulated slip", () => {
    const v = ledgerViews(rows, "NFL", 25);
    expect(v.series[0].date).toBe("2026-09-14");
    expect(v.summary.profitLoss).toBe(-1.53); // +3 +1.47 -3 -3 +0
    expect(v.byPropType.map((r) => r.key).sort()).toEqual([MIXED_PROPS, "Receptions", "Rush+Rec Yards"].sort());
  });
});

describe("entryCategory", () => {
  it("files a slip under its legs' sport and prop type, or a mixed bucket", () => {
    expect(entryCategory([{ sport: "NFL", propType: "Receptions" }, { sport: "NFL", propType: "Receptions" }])).toEqual({ sport: "NFL", propType: "Receptions" });
    expect(entryCategory([{ sport: "NFL", propType: "Receptions" }, { sport: "NFL", propType: "Rushing Yards" }])).toEqual({ sport: "NFL", propType: MIXED_PROPS });
    expect(entryCategory([])).toEqual({});
  });
});
