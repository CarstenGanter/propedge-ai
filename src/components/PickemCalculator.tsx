"use client";

import * as React from "react";
import { Calculator, Plus, Scale, Trash2, TrendingUp } from "lucide-react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { powerDevig, americanToProb } from "@/lib/analysis/marketConsensus";
import {
  PRIZEPICKS_LEG_BAR,
  STANDARD_PICK_PAYOUT,
  VALUE_MARGIN,
  entryMultiplier,
  pickBreakEven,
  quarterKelly,
} from "@/lib/analysis/pickemMath";
import { cn } from "@/lib/utils/cn";

interface SlipLegDraft {
  id: string;
  label: string;
  payout: string;
  winProbPct: string;
}

// PrizePicks 5-Pick Flex (10x for 5/5, 2x for 4/5, 0.4x for 3/5) breaks even at ~54.25% per leg (~1.843x effective).
const PRIZEPICKS_5_FLEX_EQUIV = 1 / 0.5425;

const PAYOUT_PRESETS = [
  { label: "1.55× Fav", value: "1.55" },
  { label: "1.71× Lean", value: "1.71" },
  { label: "1.82× PP 5-Power", value: (1 / PRIZEPICKS_LEG_BAR).toFixed(3) },
  { label: "1.84× PP 5-Flex", value: PRIZEPICKS_5_FLEX_EQUIV.toFixed(3) },
  { label: `${STANDARD_PICK_PAYOUT}× Underdog Std`, value: String(STANDARD_PICK_PAYOUT) },
  { label: "2.00× Even", value: "2.00" },
];

function parseAmerican(raw: string): number | null {
  const n = Number(raw.trim());
  if (!Number.isFinite(n) || (n > -100 && n < 100)) return null;
  return n;
}

export function PickemCalculator({ defaultBankroll = 100 }: { defaultBankroll?: number }) {
  // Section 1: Single-Pick EV + Live Power De-Vigger
  const [overOdds, setOverOdds] = React.useState("-135");
  const [underOdds, setUnderOdds] = React.useState("+105");
  const [chosenSide, setChosenSide] = React.useState<"OVER" | "UNDER">("OVER");
  const [useDirectProb, setUseDirectProb] = React.useState(false);
  const [directProbPct, setDirectProbPct] = React.useState("56.5");
  const [payoutRaw, setPayoutRaw] = React.useState(String(STANDARD_PICK_PAYOUT));
  const [bankrollRaw, setBankrollRaw] = React.useState(String(defaultBankroll));

  // Section 2: Quick Multi-Leg Slip Checker
  const [legs, setLegs] = React.useState<SlipLegDraft[]>([
    { id: "1", label: "Leg 1", payout: String(STANDARD_PICK_PAYOUT), winProbPct: "56.5" },
    { id: "2", label: "Leg 2", payout: String(STANDARD_PICK_PAYOUT), winProbPct: "55.8" },
    { id: "3", label: "Leg 3", payout: String(STANDARD_PICK_PAYOUT), winProbPct: "55.2" },
  ]);
  const [confirmedSlipMult, setConfirmedSlipMult] = React.useState("");

  // Compute power-method de-vig from the two sportsbook American prices.
  const overNum = parseAmerican(overOdds);
  const underNum = parseAmerican(underOdds);
  const pOverNoVig = overNum != null && underNum != null ? powerDevig(overNum, underNum) : null;
  const pOverImplied = overNum != null ? americanToProb(overNum) : null;
  const pUnderImplied = underNum != null ? americanToProb(underNum) : null;
  const holdPct =
    pOverImplied != null && pUnderImplied != null ? (pOverImplied + pUnderImplied - 1) * 100 : null;

  const activeProb = React.useMemo(() => {
    if (useDirectProb) {
      const p = Number(directProbPct) / 100;
      return Number.isFinite(p) && p > 0 && p < 1 ? p : null;
    }
    if (pOverNoVig == null) return null;
    return chosenSide === "OVER" ? pOverNoVig : 1 - pOverNoVig;
  }, [useDirectProb, directProbPct, pOverNoVig, chosenSide]);

  const payout = Number(payoutRaw);
  const validPayout = Number.isFinite(payout) && payout > 1 ? payout : null;
  const breakEven = validPayout != null ? pickBreakEven(validPayout) : null;
  const valueRatio = activeProb != null && validPayout != null ? activeProb * validPayout : null;
  const evPct = valueRatio != null ? (valueRatio - 1) * 100 : null;
  const bankroll = Number(bankrollRaw);
  const validBankroll = Number.isFinite(bankroll) && bankroll > 0 ? bankroll : 0;

  const singleVerdict =
    valueRatio == null
      ? null
      : valueRatio >= VALUE_MARGIN
        ? { label: "PLAYABLE (+EV)", tone: "success" as const }
        : valueRatio >= 1
          ? { label: "MARGINAL (PASS)", tone: "warning" as const }
          : { label: "NEGATIVE EV (PASS)", tone: "danger" as const };

  // Multi-leg slip summary
  const parsedLegs = legs.map((l) => {
    const m = Number(l.payout);
    const p = Number(l.winProbPct) / 100;
    return {
      ...l,
      m: Number.isFinite(m) && m > 1 ? m : null,
      p: Number.isFinite(p) && p > 0 && p < 1 ? p : null,
    };
  });
  const allLegsValid = parsedLegs.length >= 2 && parsedLegs.every((l) => l.m != null && l.p != null);
  const productMult = allLegsValid ? entryMultiplier(parsedLegs.map((l) => l.m)) : null;
  const typedSlipMult = Number(confirmedSlipMult);
  const effectiveSlipMult =
    confirmedSlipMult.trim() !== "" && Number.isFinite(typedSlipMult) && typedSlipMult > 1
      ? typedSlipMult
      : productMult;
  const jointProb = allLegsValid ? parsedLegs.reduce((acc, l) => acc * (l.p ?? 0), 1) : null;
  const slipEv =
    effectiveSlipMult != null && jointProb != null ? effectiveSlipMult * jointProb - 1 : null;
  const qKellyFrac =
    effectiveSlipMult != null && jointProb != null ? quarterKelly(effectiveSlipMult, jointProb) : 0;
  const qKellyDollars = validBankroll * qKellyFrac;

  function addLegFromSingle() {
    if (activeProb == null || validPayout == null) return;
    setLegs((prev) => [
      ...prev,
      {
        id: String(Date.now()),
        label: `Leg ${prev.length + 1} (${chosenSide})`,
        payout: validPayout.toFixed(2),
        winProbPct: (activeProb * 100).toFixed(1),
      },
    ]);
  }

  function addBlankLeg() {
    setLegs((prev) => [
      ...prev,
      {
        id: String(Date.now()),
        label: `Leg ${prev.length + 1}`,
        payout: String(STANDARD_PICK_PAYOUT),
        winProbPct: "55.5",
      },
    ]);
  }

  return (
    <div className="space-y-6">
      <div className="grid gap-6 lg:grid-cols-2">
        {/* Card 1: Two-Sided Power De-Vig + Pick'em Single-Leg Check */}
        <Card className="border-border-strong">
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <Scale className="h-4 w-4 text-success" />
              Single-Pick Power De-Vig &amp; EV Check
            </CardTitle>
            <CardDescription>
              Paste any sharp sportsbook&apos;s Over/Under odds (e.g. FanDuel or Pinnacle) to compute
              the exact power-method fair win probability and judge Underdog or PrizePicks payouts.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-5">
            {/* Mode Switch */}
            <div className="flex items-center gap-2 text-xs">
              <button
                type="button"
                onClick={() => setUseDirectProb(false)}
                className={cn(
                  "rounded-lg border px-3 py-1.5 font-medium transition-colors",
                  !useDirectProb
                    ? "border-success/40 bg-success/10 text-success"
                    : "border-border text-muted-foreground hover:text-foreground",
                )}
              >
                From 2-way American odds
              </button>
              <button
                type="button"
                onClick={() => setUseDirectProb(true)}
                className={cn(
                  "rounded-lg border px-3 py-1.5 font-medium transition-colors",
                  useDirectProb
                    ? "border-success/40 bg-success/10 text-success"
                    : "border-border text-muted-foreground hover:text-foreground",
                )}
              >
                Direct win probability %
              </button>
            </div>

            {!useDirectProb ? (
              <div className="space-y-3">
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="kicker block">Sportsbook Over Odds</label>
                    <input
                      type="text"
                      inputMode="numeric"
                      value={overOdds}
                      onChange={(e) => setOverOdds(e.target.value)}
                      placeholder="-135"
                      className="mt-1.5 w-full rounded-lg border border-elevated-border bg-input px-3.5 py-2.5 font-mono text-base text-foreground focus:border-success focus:outline-none"
                    />
                  </div>
                  <div>
                    <label className="kicker block">Sportsbook Under Odds</label>
                    <input
                      type="text"
                      inputMode="numeric"
                      value={underOdds}
                      onChange={(e) => setUnderOdds(e.target.value)}
                      placeholder="+105"
                      className="mt-1.5 w-full rounded-lg border border-elevated-border bg-input px-3.5 py-2.5 font-mono text-base text-foreground focus:border-success focus:outline-none"
                    />
                  </div>
                </div>

                {/* Side selector + live hold display */}
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-background/70 px-3.5 py-2.5 text-xs">
                  <div className="flex items-center gap-1.5">
                    <span className="text-muted-foreground">Taking:</span>
                    {(["OVER", "UNDER"] as const).map((side) => (
                      <button
                        key={side}
                        type="button"
                        onClick={() => setChosenSide(side)}
                        className={cn(
                          "rounded-md px-2.5 py-1 font-mono text-xs font-semibold transition-colors",
                          chosenSide === side
                            ? "bg-foreground text-background"
                            : "text-muted-foreground hover:bg-muted hover:text-foreground",
                        )}
                      >
                        {side === "OVER" ? "Higher / Over" : "Lower / Under"}
                      </button>
                    ))}
                  </div>
                  <span className="font-mono text-muted-foreground tabular-nums">
                    Hold: {holdPct != null ? `${holdPct.toFixed(2)}%` : "—"}
                  </span>
                </div>
              </div>
            ) : (
              <div>
                <label className="kicker block">Sharp No-Vig Win Probability (%)</label>
                <input
                  type="number"
                  step="0.1"
                  min="1"
                  max="99"
                  value={directProbPct}
                  onChange={(e) => setDirectProbPct(e.target.value)}
                  className="mt-1.5 w-full rounded-lg border border-elevated-border bg-input px-3.5 py-2.5 font-mono text-base text-foreground focus:border-success focus:outline-none"
                />
              </div>
            )}

            {/* Pick'em Payout Multiplier */}
            <div>
              <label className="kicker block">Pick&apos;em Per-Pick Payout Multiplier (×)</label>
              <input
                type="number"
                step="0.01"
                min="1.01"
                value={payoutRaw}
                onChange={(e) => setPayoutRaw(e.target.value)}
                className="mt-1.5 w-full rounded-lg border border-elevated-border bg-input px-3.5 py-2.5 font-mono text-base text-foreground focus:border-success focus:outline-none"
              />
              <div className="mt-2 flex flex-wrap gap-1.5">
                {PAYOUT_PRESETS.map((preset) => (
                  <button
                    key={preset.label}
                    type="button"
                    onClick={() => setPayoutRaw(preset.value)}
                    className="rounded-md border border-border bg-muted px-2 py-1 font-mono text-[11px] text-body transition-colors hover:border-border-strong hover:text-foreground"
                  >
                    {preset.label}
                  </button>
                ))}
              </div>
            </div>

            {/* Result Readout */}
            <div className="grid grid-cols-3 gap-3 rounded-xl border border-border-strong bg-background/80 p-4 tabular-nums">
              <div>
                <p className="kicker">No-Vig Win %</p>
                <p className="mt-1 font-mono text-xl font-bold text-foreground">
                  {activeProb != null ? `${(activeProb * 100).toFixed(1)}%` : "—"}
                </p>
              </div>
              <div>
                <p className="kicker">Exact Needs</p>
                <p className="mt-1 font-mono text-xl font-bold text-muted-foreground">
                  {breakEven != null ? `${(breakEven * 100).toFixed(1)}%` : "—"}
                </p>
              </div>
              <div>
                <p className="kicker">Leg EV</p>
                <p
                  className={cn(
                    "mt-1 font-mono text-xl font-bold",
                    singleVerdict?.tone === "success"
                      ? "text-success"
                      : singleVerdict?.tone === "warning"
                        ? "text-warning"
                        : singleVerdict?.tone === "danger"
                          ? "text-danger"
                          : "text-muted-foreground",
                  )}
                >
                  {evPct != null ? `${evPct >= 0 ? "+" : ""}${evPct.toFixed(1)}%` : "—"}
                </p>
              </div>

              <div className="col-span-3 flex flex-wrap items-center justify-between gap-2 border-t border-border pt-3">
                {singleVerdict ? (
                  <span
                    className={cn(
                      "rounded-full border px-3 py-1 font-mono text-xs font-semibold",
                      singleVerdict.tone === "success"
                        ? "border-success/30 bg-success/10 text-success"
                        : singleVerdict.tone === "warning"
                          ? "border-warning/30 bg-warning/10 text-warning"
                          : "border-danger/30 bg-danger/10 text-danger",
                    )}
                  >
                    {singleVerdict.label}
                  </span>
                ) : (
                  <span className="text-xs text-muted-foreground">Enter valid odds &amp; multiplier above</span>
                )}
                <Button
                  type="button"
                  size="sm"
                  variant="secondary"
                  onClick={addLegFromSingle}
                  disabled={activeProb == null || validPayout == null}
                >
                  <Plus className="h-3.5 w-3.5" /> Add leg to slip →
                </Button>
              </div>
            </div>
          </CardContent>
        </Card>

        {/* Card 2: Multi-Leg Pick'em Slip EV + Quarter-Kelly Sizer */}
        <Card className="border-border-strong">
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <TrendingUp className="h-4 w-4 text-primary" />
              Slip EV &amp; Quarter-Kelly Bankroll Sizer
            </CardTitle>
            <CardDescription>
              Combine 2–6 independent legs to verify joint hit probability, net slip EV, and
              disciplined Quarter-Kelly sizing (assumes confirmed Underdog/PrizePicks payout).
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="kicker block">Your Bankroll ($)</label>
                <input
                  type="number"
                  step="10"
                  min="1"
                  value={bankrollRaw}
                  onChange={(e) => setBankrollRaw(e.target.value)}
                  className="mt-1.5 w-full rounded-lg border border-elevated-border bg-input px-3 py-2 font-mono text-sm text-foreground focus:border-success focus:outline-none"
                />
              </div>
              <div>
                <label className="kicker block">Confirmed Total Mult (optional)</label>
                <input
                  type="number"
                  step="0.05"
                  min="1.1"
                  value={confirmedSlipMult}
                  onChange={(e) => setConfirmedSlipMult(e.target.value)}
                  placeholder={productMult != null ? `${productMult.toFixed(2)}× (product)` : "Auto product"}
                  className="mt-1.5 w-full rounded-lg border border-elevated-border bg-input px-3 py-2 font-mono text-sm text-foreground focus:border-success focus:outline-none"
                />
              </div>
            </div>

            {/* Editable Legs List */}
            <div className="space-y-2">
              <div className="grid grid-cols-[1fr_84px_84px_32px] gap-2 px-1 font-mono text-[10px] uppercase tracking-wider text-muted-foreground">
                <span>Leg</span>
                <span className="text-right">Mult (×)</span>
                <span className="text-right">Win %</span>
                <span />
              </div>
              {legs.map((leg, idx) => (
                <div key={leg.id} className="grid grid-cols-[1fr_84px_84px_32px] items-center gap-2">
                  <input
                    type="text"
                    value={leg.label}
                    onChange={(e) =>
                      setLegs((prev) =>
                        prev.map((x, i) => (i === idx ? { ...x, label: e.target.value } : x)),
                      )
                    }
                    className="h-9 rounded-lg border border-elevated-border bg-input px-2.5 text-xs text-foreground"
                  />
                  <input
                    type="number"
                    step="0.01"
                    value={leg.payout}
                    onChange={(e) =>
                      setLegs((prev) =>
                        prev.map((x, i) => (i === idx ? { ...x, payout: e.target.value } : x)),
                      )
                    }
                    className="h-9 rounded-lg border border-elevated-border bg-input px-2 text-right font-mono text-xs text-foreground tabular-nums"
                  />
                  <input
                    type="number"
                    step="0.1"
                    value={leg.winProbPct}
                    onChange={(e) =>
                      setLegs((prev) =>
                        prev.map((x, i) => (i === idx ? { ...x, winProbPct: e.target.value } : x)),
                      )
                    }
                    className="h-9 rounded-lg border border-elevated-border bg-input px-2 text-right font-mono text-xs text-foreground tabular-nums"
                  />
                  <button
                    type="button"
                    onClick={() => setLegs((prev) => prev.filter((_, i) => i !== idx))}
                    disabled={legs.length <= 2}
                    aria-label="Remove leg"
                    className="flex h-9 w-8 items-center justify-center rounded-lg text-muted-foreground hover:bg-muted hover:text-danger disabled:opacity-30"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              ))}
              {legs.length < 6 && (
                <Button type="button" variant="ghost" size="sm" onClick={addBlankLeg} className="w-full">
                  <Plus className="h-3.5 w-3.5" /> Add another leg
                </Button>
              )}
            </div>

            {/* Slip Output Box */}
            <div className="space-y-2.5 rounded-xl border border-border-strong bg-background/80 p-4 text-xs tabular-nums">
              <div className="flex items-center justify-between">
                <span className="text-muted-foreground">Effective slip multiplier</span>
                <span className="font-mono text-sm font-semibold text-foreground">
                  {effectiveSlipMult != null ? `${effectiveSlipMult.toFixed(2)}×` : "—"}
                </span>
              </div>
              <div className="flex items-center justify-between">
                <span className="text-muted-foreground">Joint hit probability (all {legs.length} legs)</span>
                <span className="font-mono text-sm font-semibold text-foreground">
                  {jointProb != null ? `${(jointProb * 100).toFixed(2)}%` : "—"}
                </span>
              </div>
              <div className="flex items-center justify-between">
                <span className="text-muted-foreground">Slip Expected Value (EV)</span>
                <span
                  className={cn(
                    "font-mono text-base font-bold",
                    slipEv == null
                      ? "text-muted-foreground"
                      : slipEv >= 0.02
                        ? "text-success"
                        : slipEv >= 0
                          ? "text-warning"
                          : "text-danger",
                  )}
                >
                  {slipEv != null ? `${slipEv >= 0 ? "+" : ""}${(slipEv * 100).toFixed(1)}%` : "—"}
                </span>
              </div>
              <div className="flex items-center justify-between border-t border-border pt-2.5">
                <div>
                  <span className="font-medium text-foreground">Quarter-Kelly stake</span>
                  <span className="ml-1.5 font-mono text-[11px] text-muted-foreground">
                    ({(qKellyFrac * 100).toFixed(2)}% of bankroll)
                  </span>
                </div>
                <span className="font-mono text-base font-bold text-primary">
                  ${qKellyDollars.toFixed(2)}
                </span>
              </div>
            </div>
          </CardContent>
        </Card>
      </div>

      {/* Reference Bar: Break-Even Cheatsheet */}
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-sm">
            <Calculator className="h-4 w-4 text-muted-foreground" />
            Pick&apos;em Break-Even Reference Table (PropEdge +2% Cushion Rule)
          </CardTitle>
        </CardHeader>
        <CardContent>
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-5 tabular-nums">
            {[
              { name: "Underdog 1.55× Fav", mult: 1.55 },
              { name: "Underdog 1.71× Lean", mult: 1.71 },
              { name: "PrizePicks 5-Power", mult: 1 / PRIZEPICKS_LEG_BAR },
              { name: "Underdog 1.87× Std", mult: STANDARD_PICK_PAYOUT },
              { name: "Underdog 2.00× Dog", mult: 2.0 },
            ].map((row) => {
              const be = (1 / row.mult) * 100;
              const greenBar = (VALUE_MARGIN / row.mult) * 100;
              return (
                <div key={row.name} className="rounded-lg border border-border bg-background/70 p-3">
                  <div className="text-xs font-medium text-foreground">{row.name}</div>
                  <div className="mt-1.5 font-mono text-sm font-bold text-muted-foreground">
                    Needs {be.toFixed(1)}%
                  </div>
                  <div className="mt-0.5 font-mono text-[11px] text-success">
                    Playable ≥ {greenBar.toFixed(1)}%
                  </div>
                </div>
              );
            })}
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
