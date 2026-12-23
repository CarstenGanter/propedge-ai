// @vitest-environment jsdom
import * as React from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CrossSportPrizePicksEdge } from "@/lib/prizePicksFlexBuilder";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh() {} }), usePathname: () => "/parlays" }));
vi.mock("next/link", () => ({ default: (p: { children: React.ReactNode }) => React.createElement("a", null, p.children) }));
vi.mock("@/server/actions/parlays", () => ({ createPrizePicksFlexSlip: vi.fn() }));
import { CrossSportFlexBuilderCard } from "./CrossSportFlexBuilderCard";

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

const leg = (i: number): CrossSportPrizePicksEdge => ({
  propId: `p${i}`, playerName: `Player ${i}.`, team: `T${i}`, opponent: `O${i}`, sport: "NBA", date: "2026-12-22",
  gameStartTime: null, playerTeamId: `T${i}`, propType: "Points", prizePicksLine: 20.5, booksLine: 20.5, direction: "OVER",
  prob: 0.6, pPush: 0, value: 1.1, flexValue: 1.1, source: "EXACT_LINE", lineGroups: 3, onBoard: true,
});

describe("CrossSportFlexBuilderCard state that follows its props", () => {
  let el: HTMLDivElement;
  let root: Root;
  beforeEach(() => {
    el = document.body.appendChild(document.createElement("div"));
    root = createRoot(el);
  });
  afterEach(() => act(() => root.unmount()));

  const draw = (ids: number[], currentBankroll = 100) =>
    act(() =>
      root.render(
        React.createElement(CrossSportFlexBuilderCard, {
          today: "2026-12-22", candidates: ids.map(leg), initialSelectedIds: ids.slice(0, 5).map((i) => `p${i}`),
          totalScannedProps: 9, scannedPropsBySport: { NBA: 9 }, currentBankroll, defaultStake: 3,
        }),
      ),
    );
  const fields = () => [...el.querySelectorAll("input")].filter((i) => i.type !== "checkbox");
  const [STAKE, MULT] = [0, 1];
  const type = (i: number, v: string) =>
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(fields()[i], v);
      fields()[i].dispatchEvent(new Event("input", { bubbles: true }));
    });
  const toggle = (i: number) =>
    act(() => {
      const row = [...el.querySelectorAll<HTMLElement>("button,label")].filter((b) => b.textContent?.includes(`Player ${i}.`)).at(-1);
      if (!row) throw new Error(`no row for Player ${i}`);
      row.click();
    });

  it("resets the multiplier when the slip size changes, dropping what was typed for the old size", () => {
    draw([1, 2, 3, 4, 5, 6]);
    expect(fields()[MULT].value).toBe("10");
    type(MULT, "9");
    expect(fields()[MULT].value).toBe("9");
    toggle(6);
    expect(fields()[MULT].value).toBe("25");
  });

  it("follows the recommended stake until one is typed, then keeps the typed one", () => {
    draw([1, 2, 3, 4, 5, 6]);
    const recommended = fields()[STAKE].value;
    toggle(6);
    expect(fields()[STAKE].value).not.toBe("");
    type(STAKE, "4.5");
    toggle(6);
    expect(fields()[STAKE].value).toBe("4.5");
    expect(recommended).not.toBe("4.5");
  });

  it("drops legs that left the pool, and starts over when none are left", () => {
    draw([1, 2, 3, 4, 5]);
    draw([2, 3, 4, 6, 7]); // 1 and 5 went stale: three legs remain, a 3x slip
    expect(fields()[MULT].value).toBe("3");
    draw([11, 12, 13, 14, 15]);
    expect(fields()[MULT].value).toBe("10");
  });

  it("suggests no stake on an empty bankroll, but still lets a placed bet be logged", () => {
    draw([1, 2, 3, 4, 5], -14.92);
    const log = () => [...el.querySelectorAll("button")].find((b) => b.textContent?.includes("Log PrizePicks"))!;
    expect(fields()[STAKE].value).toBe("");
    expect(log().disabled).toBe(true);
    expect(el.textContent).toContain("Your bankroll is -$14.92");
    type(STAKE, "5");
    expect(log().disabled).toBe(false);
  });
});
