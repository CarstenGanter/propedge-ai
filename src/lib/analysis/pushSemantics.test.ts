import { describe, expect, it } from "vitest";
import { buildConsensus, consensusSideOutcome, consensusSideProb, readAtLine, type RawQuote } from "./marketConsensus";
import { slipEconomics, slipStateEv } from "./pickemMath";

const q = (book: string, line: number, over: number, under: number): RawQuote => ({ book, line, over, under });
const receptions = [q("fanduel", 3.5, -120, 100), q("draftkings", 3.5, -115, -105), q("betmgm", 4.5, 150, -180)];

describe("a whole-number line separates win, tie and loss", () => {
  const { model } = buildConsensus("Receptions", receptions);

  it("at 4 catches a tie is possible: the three add to 1 and the board's price is P(win | graded)", () => {
    for (const dir of ["OVER", "UNDER"] as const) {
      const o = consensusSideOutcome(model!, 4, dir);
      expect(o.pPush).toBeGreaterThan(0.05);
      expect(o.pWin + o.pPush + o.pLoss).toBeCloseTo(1, 12);
      expect(o.pWinGivenNoPush).toBeCloseTo(o.pWin / (o.pWin + o.pLoss), 12);
      expect(consensusSideProb(model!, 4, dir)).toBe(o.pWinGivenNoPush);
    }
    // Over and Under, given the leg is graded, are complements.
    expect(consensusSideProb(model!, 4, "OVER") + consensusSideProb(model!, 4, "UNDER")).toBeCloseTo(1, 12);
  });

  it("at a half-point line there is no tie, so win given graded is simply win", () => {
    const o = consensusSideOutcome(model!, 3.5, "OVER");
    expect(o.pPush).toBe(0);
    expect(o.pWin).toBe(o.pWinGivenNoPush);
  });

  it("at a whole-number line the books posted, their two-way price is P(over | graded) — not inflated by removing the tie again", () => {
    const posted = buildConsensus("Receptions", [q("fanduel", 4, -110, -110), q("draftkings", 4, -110, -110), q("betmgm", 4, -110, -110)]).model!;
    const o = consensusSideOutcome(posted, 4, "OVER");
    expect(readAtLine(posted, 4).source).toBe("EXACT_LINE");
    expect(o.pWinGivenNoPush).toBeCloseTo(readAtLine(posted, 4).pOver, 12);
    expect(o.pPush).toBeGreaterThan(0);
  });
});

describe("slip EV over win / tie / loss", () => {
  it("with no ties possible it is multiplier x P(all) - 1", () => {
    const s = slipStateEv(3.5, [{ pWin: 0.56, pPush: 0 }, { pWin: 0.55, pPush: 0 }]);
    expect(s.ev).toBeCloseTo(3.5 * 0.56 * 0.55 - 1, 12);
    expect(s.exact).toBe(true);
  });

  it("a 2-pick with a tie refunds: the state space counts that as stake back, not a loss", () => {
    const s = slipStateEv(3.5, [{ pWin: 0.5, pPush: 0.1 }, { pWin: 0.5, pPush: 0.1 }]);
    expect(s.pAllWin).toBeCloseTo(0.25, 12);
    expect(s.pRefund).toBeCloseTo(1 - 0.9 * 0.9, 12);
    expect(s.pLoss).toBeCloseTo(0.81 - 0.25, 12);
    expect(s.ev).toBeCloseTo(0.25 * 2.5 - 0.56, 12);
    expect(s.pAllWin + s.pRefund + s.pLoss + s.pReducedWin).toBeCloseTo(1, 12);
    expect(s.exact).toBe(true);
  });

  it("a 3-pick that can tie has a reduced-win mass it does not price, and says so", () => {
    const s = slipStateEv(6.5, [{ pWin: 0.5, pPush: 0.1 }, { pWin: 0.55, pPush: 0 }, { pWin: 0.55, pPush: 0 }]);
    expect(s.pReducedWin).toBeCloseTo(0.1 * 0.55 * 0.55, 12);
    expect(s.exact).toBe(false);
  });

  it("slipEconomics switches to the state space when a leg can tie", () => {
    const flat = slipEconomics(3.5, [0.5 / 0.9, 0.5 / 0.9]);
    const aware = slipEconomics(3.5, [0.5 / 0.9, 0.5 / 0.9], { legPush: [0.1, 0.1] });
    expect(aware.pushAware).toBe(true);
    expect(aware.ev!).toBeCloseTo(0.25 * 2.5 - 0.56, 12);
    expect(flat.ev!).not.toBeCloseTo(aware.ev!, 3);
  });
});
