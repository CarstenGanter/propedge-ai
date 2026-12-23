// @vitest-environment jsdom
import * as React from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { buildConsensus, consensusSideProb } from "@/lib/analysis/marketConsensus";
import { PromoOptimizerCard } from "./PromoOptimizerCard";

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

const model = buildConsensus("Points", ["fanduel", "draftkings", "betmgm"].map((book) => ({ book, line: 19.5, over: -110, under: -110 }))).model!;

describe("PromoOptimizerCard", () => {
  let el: HTMLDivElement;
  let root: Root;
  beforeEach(() => {
    el = document.body.appendChild(document.createElement("div"));
    root = createRoot(el);
  });
  afterEach(() => act(() => root.unmount()));
  const draw = (props: React.ComponentProps<typeof PromoOptimizerCard>) => act(() => root.render(React.createElement(PromoOptimizerCard, props)));
  const field = (id: string) => el.querySelector<HTMLInputElement>(`#${id}`)!;
  const type = (id: string, v: string) =>
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(field(id), v);
      field(id).dispatchEvent(new Event("input", { bubbles: true }));
    });

  it("prices a Taco line from the books' odds", () => {
    draw({ tacoProps: [{ label: "Jayson Tatum Points", booksLine: 19.5, model }] });
    expect(field("promo-prob").value).toBe("69");
    type("taco-player", "Jayson Tatum Points");
    expect(field("promo-prob").value).toBe("69");
    type("taco-line", "14.5");
    const p = consensusSideProb(model, 14.5, "OVER");
    expect(p).toBeGreaterThan(0.6);
    expect(field("promo-prob").value).toBe((p * 100).toFixed(1));
  });

  it("shows a losing Protected Play as a loss, and never offers a Power Play for it", () => {
    draw({});
    expect(el.textContent).toContain("No upcoming props with fresh odds");
    type("prot-leg", "44");
    const card = el.textContent!.slice(el.textContent!.indexOf("Flex Friday Protected Play"));
    expect(card).toMatch(/-\$\d/);
    expect(card).not.toContain("+$");
    expect(card).not.toMatch(/6-Pick Power/);
  });
});
