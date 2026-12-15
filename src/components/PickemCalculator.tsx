"use client";

import * as React from "react";
import { Calculator, Plus, Scale, Trash2, TrendingUp } from "lucide-react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { powerDevig, worstCaseDevig, americanToProb } from "@/lib/analysis/marketConsensus";
import {
  PRIZEPICKS_FIVE_FLEX_BAR,
  PRIZEPICKS_SIX_FLEX_BAR,
  PRIZEPICKS_THREE_POWER_BAR,
  PRIZEPICKS_LEG_BAR,
  UNDERDOG_SIX_FLEX_BAR,
  UNDERDOG_FLEX_PAYOUTS,
  STANDARD_PICK_PAYOUT,
  VALUE_MARGIN,
  entryMultiplier,
  pickBreakEven,
  quarterKelly,
} from "@/lib/analysis/pickemMath";
import { PRIZEPICKS_FLEX_PAYOUTS } from "@/lib/settlement";
import { prizePicksFlexSlipEV } from "@/lib/prizePicksFlexBuilder";
import { cn } from "@/lib/utils/cn";

type SlipMode = "pp_flex" | "ud_flex" | "power";

interface SlipLegDraft {
  id: string;
  label: string;
  payout: string;
  winProbPct: string;
}

const PRIZEPICKS_5_FLEX_EQUIV = 1 / PRIZEPICKS_FIVE_FLEX_BAR;
const PRIZEPICKS_6_FLEX_EQUIV = 1 / PRIZEPICKS_SIX_FLEX_BAR;
const UNDERDOG_6_FLEX_EQUIV = 1 / UNDERDOG_SIX_FLEX_BAR;
const PRIZEPICKS_3_POWER_EQUIV = 1 / PRIZEPICKS_THREE_POWER_BAR;

const PAYOUT_PRESETS = [
  { label: "1.86× UD 6-Flex", value: UNDERDOG_6_FLEX_EQUIV.toFixed(3) },
  { label: "1.85× PP 6-Flex", value: PRIZEPICKS_6_FLEX_EQUIV.toFixed(3) },
  { label: "1.84× PP 5-Flex", value: PRIZEPICKS_5_FLEX_EQUIV.toFixed(3) },
  { label: "1.82× PP 3-Power (6×)", value: PRIZEPICKS_3_POWER_EQUIV.toFixed(3) },
  { label: `${STANDARD_PICK_PAYOUT}× Underdog Std`, value: String(STANDARD_PICK_PAYOUT) },
  { label: "2.00× Even", value: "2.00" },
];

function parseAmerican(raw: string): number | null {
  const n = Number(raw.trim());
  if (!Number.isFinite(n) || (n > -100 && n < 100)) return null;
  return n;
}

export function PickemCalculator({ defaultBankroll = 100 }: { defaultBankroll?: number }) {
  // Section 1: Single-Pick EV + Live Worst-Case / Power De-Vigger
  const [overOdds, setOverOdds] = React.useState("-135");
  const [underOdds, setUnderOdds] = React.useState("+105");
  const [chosenSide, setChosenSide] = React.useState<"OVER" | "UNDER">("OVER");
  const [devigMode, setDevigMode] = React.useState<"worst" | "power">("worst");
  const [useDirectProb, setUseDirectProb] = React.useState(false);
  const [directProbPct, setDirectProbPct] = React.useState("56.5");
  const [payoutRaw, setPayoutRaw] = React.useState(UNDERDOG_6_FLEX_EQUIV.toFixed(3));
  const [bankrollRaw, setBankrollRaw] = React.useState(String(Math.round(defaultBankroll * 100) / 100));

  // Section 2: Quick Multi-Leg Slip Checker
  const [slipMode, setSlipMode] = React.useState<SlipMode>("pp_flex");
  const [legs, setLegs] = React.useState<SlipLegDraft[]>([
    { id: "1", label: "Leg 1", payout: String(STANDARD_PICK_PAYOUT), winProbPct: "56.5" },
    { id: "2", label: "Leg 2", payout: String(STANDARD_PICK_PAYOUT), winProbPct: "55.8" },
    { id: "3", label: "Leg 3", payout: String(STANDARD_PICK_PAYOUT), winProbPct: "55.5" },
    { id: "4", label: "Leg 4", payout: String(STANDARD_PICK_PAYOUT), winProbPct: "55.2" },
    { id: "5", label: "Leg 5", payout: String(STANDARD_PICK_PAYOUT), winProbPct: "55.0" },
  ]);
  const [confirmedSlipMult, setConfirmedSlipMult] = React.useState("");

  // Compute worst-case & power de-vig from the two sportsbook American prices.
  const overNum = parseAmerican(overOdds);
  const underNum = parseAmerican(underOdds);
  const wcDevig = overNum != null && underNum != null ? worstCaseDevig(overNum, underNum) : null;
  const pOverPower = overNum != null && underNum != null ? powerDevig(overNum, underNum) : null;
  const pOverImplied = overNum != null ? americanToProb(overNum) : null;
  const pUnderImplied = underNum != null ? americanToProb(underNum) : null;
  const holdPct =
    pOverImplied != null && pUnderImplied != null ? (pOverImplied + pUnderImplied - 1) * 100 : null;

  const activeProb = React.useMemo(() => {
    if (useDirectProb) {
      const p = Number(directProbPct) / 100;
      return Number.isFinite(p) && p > 0 && p < 1 ? p : null;
    }
    if (devigMode === "worst") {
      if (!wcDevig) return null;
      return chosenSide === "OVER" ? wcDevig.over : wcDevig.under;
    }
    if (pOverPower == null) return null;
    return chosenSide === "OVER" ? pOverPower : 1 - pOverPower;
  }, [useDirectProb, directProbPct, devigMode, wcDevig, pOverPower, chosenSide]);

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

  // Multi-leg slip summary (Exact Flex DP vs Power All-or-Nothing)
  const parsedLegs = legs.map((l) => {
    const m = Number(l.payout);
    const p = Number(l.winProbPct) / 100;
    return {
      ...l,
      m: Number.isFinite(m) && m > 1 ? m : null,
      p: Number.isFinite(p) && p > 0 && p < 1 ? p : null,
    };
  });
  const allProbsValid = parsedLegs.length >= 2 && parsedLegs.every((l) => l.p != null);
  const allLegsValid = allProbsValid && parsedLegs.every((l) => l.m != null);
  const isFlexMode = slipMode === "pp_flex" || slipMode === "ud_flex";
  const activeFlexTable =
    slipMode === "ud_flex" ? UNDERDOG_FLEX_PAYOUTS : PRIZEPICKS_FLEX_PAYOUTS;

  const flexEval = React.useMemo(() => {
    if (!isFlexMode || !allProbsValid) return null;
    const probs = parsedLegs.map((l) => l.p!);
    const tiers = activeFlexTable[probs.length];
    if (!tiers) return null;
    const econ = prizePicksFlexSlipEV(probs, { payoutTable: activeFlexTable });
    if (!econ) return null;
    return {
      ...econ,
      tiers,
    };
  }, [isFlexMode, allProbsValid, parsedLegs, activeFlexTable]);

  const productMult = allLegsValid ? entryMultiplier(parsedLegs.map((l) => l.m)) : null;
  const typedSlipMult = Number(confirmedSlipMult);
  const effectiveSlipMult = isFlexMode
    ? flexEval?.topMultiplier ?? null
    : confirmedSlipMult.trim() !== "" && Number.isFinite(typedSlipMult) && typedSlipMult > 1
      ? typedSlipMult
      : productMult;
  const jointProb = allProbsValid ? parsedLegs.reduce((acc, l) => acc * (l.p ?? 0), 1) : null;
  const slipEv = isFlexMode
    ? flexEval?.ev ?? null
    : effectiveSlipMult != null && jointProb != null
      ? effectiveSlipMult * jointProb - 1
      : null;
  const qKellyFrac = isFlexMode
    ? flexEval?.quarterKellyFraction ?? 0
    : effectiveSlipMult != null && jointProb != null
      ? quarterKelly(effectiveSlipMult, jointProb)
      : 0;
  const qKellyDollars = validBankroll * qKellyFrac;

  function makeLegId() {
    return `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
  }

  function addLegFromSingle() {
    if (activeProb == null || validPayout == null) return;
    setLegs((prev) => {
      if (prev.length >= 6) return prev;
      return [
        ...prev,
        {
          id: makeLegId(),
          label: useDirectProb ? `Leg ${prev.length + 1}` : `Leg ${prev.length + 1} (${chosenSide})`,
          payout: validPayout.toFixed(2),
          winProbPct: (activeProb * 100).toFixed(1),
        },
      ];
    });
  }

  function addBlankLeg() {
    setLegs((prev) => {
      if (prev.length >= 6) return prev;
      return [
        ...prev,
        {
          id: makeLegId(),
          label: `Leg ${prev.length + 1}`,
          payout: String(STANDARD_PICK_PAYOUT),
          winProbPct: "55.5",
        },
      ];
    });
  }

  return (
    <div className="space-y-6">
      <div className="grid gap-6 lg:grid-cols-2">
        {/* Card 1: Two-Sided Power De-Vig + Pick'em Single-Leg Check */}
        <Card className="border-border-strong">
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <Scale className="h-4 w-4 text-success" />
              Single-Pick Worst-Case De-Vig &amp; EV Check
            </CardTitle>
            <CardDescription>
              Paste any sharp sportsbook&apos;s Over/Under odds (e.g. Pinnacle, Novig, or FanDuel).
              Worst-case devig takes the conservative minimum across Multiplicative, Additive, and
              Power methods so juiced alt-lines don&apos;t produce false positives.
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

                {/* Side selector + devig method + live hold & width display */}
                <div className="space-y-2 rounded-lg border border-border bg-background/70 px-3.5 py-2.5 text-xs">
                  <div className="flex flex-wrap items-center justify-between gap-2">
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
                    <div className="flex items-center gap-2 font-mono text-muted-foreground tabular-nums">
                      <span>Hold: {holdPct != null ? `${holdPct.toFixed(2)}%` : "—"}</span>
                      {wcDevig && <span>· Width: {wcDevig.widthCents}¢</span>}
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border/60 pt-2">
                    <div className="flex items-center gap-1.5">
                      <span className="text-muted-foreground">Method:</span>
                      {(
                        [
                          { id: "worst", label: "Worst-Case (Min)" },
                          { id: "power", label: "Power Only" },
                        ] as const
                      ).map((m) => (
                        <button
                          key={m.id}
                          type="button"
                          onClick={() => setDevigMode(m.id)}
                          className={cn(
                            "rounded-md px-2 py-0.5 font-mono text-[11px] font-medium transition-colors",
                            devigMode === m.id
                              ? "bg-success/15 text-success border border-success/30"
                              : "text-muted-foreground hover:text-foreground",
                          )}
                        >
                          {m.label}
                        </button>
                      ))}
                    </div>
                    {wcDevig && (
                      <span className="font-mono text-[11px] text-muted-foreground tabular-nums">
                        Mult{" "}
                        {((chosenSide === "OVER" ? wcDevig.multOver : 1 - wcDevig.multOver) * 100).toFixed(1)}% ·
                        Add{" "}
                        {((chosenSide === "OVER" ? wcDevig.addOver : 1 - wcDevig.addOver) * 100).toFixed(1)}% ·
                        Pow{" "}
                        {((chosenSide === "OVER" ? wcDevig.powerOver : 1 - wcDevig.powerOver) * 100).toFixed(1)}%
                      </span>
                    )}
                  </div>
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
                  disabled={activeProb == null || validPayout == null || legs.length >= 6}
                >
                  <Plus className="h-3.5 w-3.5" />{" "}
                  {legs.length >= 6 ? "Slip full (6 max)" : "Add leg to slip →"}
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
              Slip EV &amp; Exact Quarter-Kelly Sizer
            </CardTitle>
            <CardDescription>
              Price exact PrizePicks Flex, Underdog Flex (53.8% 6-leg bar), or all-or-nothing Power
              slips with exact concave Quarter-Kelly sizing.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            {/* Slip Mode Selector */}
            <div className="flex flex-wrap items-center gap-1.5 text-xs">
              {(
                [
                  { id: "pp_flex", label: "PrizePicks Flex" },
                  { id: "ud_flex", label: "Underdog Flex" },
                  { id: "power", label: "Power (All-or-Nothing)" },
                ] as const
              ).map((mode) => (
                <button
                  key={mode.id}
                  type="button"
                  onClick={() => setSlipMode(mode.id)}
                  className={cn(
                    "rounded-lg border px-2.5 py-1.5 font-medium transition-colors",
                    slipMode === mode.id
                      ? "border-primary/40 bg-primary/10 text-primary"
                      : "border-border text-muted-foreground hover:text-foreground",
                  )}
                >
                  {mode.label}
                </button>
              ))}
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label htmlFor="calc-bankroll" className="kicker block">
                  Your Bankroll ($)
                </label>
                <input
                  id="calc-bankroll"
                  name="bankroll"
                  type="number"
                  step="1"
                  min="1"
                  value={bankrollRaw}
                  onChange={(e) => setBankrollRaw(e.target.value)}
                  className="mt-1.5 w-full rounded-lg border border-elevated-border bg-input px-3 py-2 font-mono text-sm text-foreground focus:border-success focus:outline-none"
                />
              </div>
              {!isFlexMode ? (
                <div>
                  <label htmlFor="calc-slip-mult" className="kicker block">
                    Confirmed Total Mult (optional)
                  </label>
                  <input
                    id="calc-slip-mult"
                    name="confirmedSlipMult"
                    type="number"
                    step="0.05"
                    min="1.1"
                    value={confirmedSlipMult}
                    onChange={(e) => setConfirmedSlipMult(e.target.value)}
                    placeholder={
                      productMult != null ? `${productMult.toFixed(2)}× (product)` : "Auto product"
                    }
                    className="mt-1.5 w-full rounded-lg border border-elevated-border bg-input px-3 py-2 font-mono text-sm text-foreground focus:border-success focus:outline-none"
                  />
                </div>
              ) : (
                <div className="rounded-lg border border-border bg-background/70 px-3 py-2 text-xs">
                  <div className="kicker">Active Payout Table</div>
                  <div className="mt-1 font-mono text-[11px] text-foreground tabular-nums">
                    {flexEval
                      ? Object.entries(flexEval.tiers)
                          .sort((a, b) => Number(b[0]) - Number(a[0]))
                          .map(([hits, mult]) => `${hits}/${legs.length}: ${mult}×`)
                          .join(" · ")
                      : "2–6 legs supported"}
                  </div>
                </div>
              )}
            </div>

            {/* Editable Legs List */}
            <div className="space-y-2">
              <div
                className={cn(
                  "grid gap-2 px-1 font-mono text-[10px] uppercase tracking-wider text-muted-foreground",
                  isFlexMode ? "grid-cols-[1fr_84px_32px]" : "grid-cols-[1fr_84px_84px_32px]",
                )}
              >
                <span>Leg</span>
                {!isFlexMode && <span className="text-right">Mult (×)</span>}
                <span className="text-right">Win %</span>
                <span />
              </div>
              {legs.map((leg, idx) => (
                <div
                  key={leg.id}
                  className={cn(
                    "grid items-center gap-2",
                    isFlexMode ? "grid-cols-[1fr_84px_32px]" : "grid-cols-[1fr_84px_84px_32px]",
                  )}
                >
                  <input
                    type="text"
                    aria-label={`Leg ${idx + 1} label`}
                    value={leg.label}
                    onChange={(e) =>
                      setLegs((prev) =>
                        prev.map((x, i) => (i === idx ? { ...x, label: e.target.value } : x)),
                      )
                    }
                    className="h-9 rounded-lg border border-elevated-border bg-input px-2.5 text-xs text-foreground"
                  />
                  {!isFlexMode && (
                    <input
                      type="number"
                      aria-label={`Leg ${idx + 1} multiplier`}
                      step="0.01"
                      value={leg.payout}
                      onChange={(e) =>
                        setLegs((prev) =>
                          prev.map((x, i) => (i === idx ? { ...x, payout: e.target.value } : x)),
                        )
                      }
                      className="h-9 rounded-lg border border-elevated-border bg-input px-2 text-right font-mono text-xs text-foreground tabular-nums"
                    />
                  )}
                  <input
                    type="number"
                    aria-label={`Leg ${idx + 1} win probability percent`}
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
                <span className="text-muted-foreground">
                  {isFlexMode ? "Top tier multiplier" : "Effective slip multiplier"}
                </span>
                <span className="font-mono text-sm font-semibold text-foreground">
                  {effectiveSlipMult != null ? `${effectiveSlipMult.toFixed(2)}×` : "—"}
                </span>
              </div>
              <div className="flex items-center justify-between">
                <span className="text-muted-foreground">
                  {isFlexMode
                    ? `Sweep chance (${legs.length}/${legs.length}) / Any cash`
                    : `Joint hit probability (all ${legs.length} legs)`}
                </span>
                <span className="font-mono text-sm font-semibold text-foreground">
                  {isFlexMode && flexEval
                    ? `${(flexEval.pFullHit * 100).toFixed(2)}% / ${(flexEval.pAnyCash * 100).toFixed(1)}%`
                    : jointProb != null
                      ? `${(jointProb * 100).toFixed(2)}%`
                      : "—"}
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
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6 tabular-nums">
            {[
              { name: "Underdog 1.87× Std", mult: STANDARD_PICK_PAYOUT },
              { name: "Underdog 6-Flex", mult: UNDERDOG_6_FLEX_EQUIV },
              { name: "PrizePicks 6-Flex", mult: PRIZEPICKS_6_FLEX_EQUIV },
              { name: "PrizePicks 5-Flex", mult: PRIZEPICKS_5_FLEX_EQUIV },
              { name: "PP 5-Power", mult: 1 / PRIZEPICKS_LEG_BAR },
              { name: "PP 3-Power (6×)", mult: PRIZEPICKS_3_POWER_EQUIV },
            ].map((row) => {
              const be = (1 / row.mult) * 100;
              const greenBar = (VALUE_MARGIN / row.mult) * 100;
              return (
                <div key={row.name} className="rounded-lg border border-border bg-background/70 p-3">
                  <div className="text-xs font-medium text-foreground">{row.name}</div>
                  <div className="mt-1.5 font-mono text-sm font-bold text-muted-foreground">
                    Needs {be.toFixed(2)}%
                  </div>
                  <div className="mt-0.5 font-mono text-[11px] text-success">
                    Playable ≥ {greenBar.toFixed(2)}%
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
