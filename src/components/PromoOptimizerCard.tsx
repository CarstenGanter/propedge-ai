"use client";

import * as React from "react";
import { Flame, Gift, ShieldCheck, Sparkles } from "lucide-react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  compareProtectedPlayStrategies,
  compareTacoPairings,
} from "@/lib/analysis/promoMath";
import { cn } from "@/lib/utils/cn";

export function PromoOptimizerCard({
  todaySharpProbs = [],
}: {
  /** Today's live PrizePicks Scanner companion leg win probs (0..1), if any are loaded. */
  todaySharpProbs?: { label: string; prob: number }[];
}) {
  // Taco Tuesday / Free Square / Gimme Pick Optimizer
  const [platform, setPlatform] = React.useState<"prizepicks" | "underdog">("prizepicks");
  const [promoProbPct, setPromoProbPct] = React.useState("80");
  const [companionProbPct, setCompanionProbPct] = React.useState("56.5");
  const [tacoStakeRaw, setTacoStakeRaw] = React.useState("20");
  const [useTodayLegs, setUseTodayLegs] = React.useState(false);

  // Flex Friday Protected Play Optimizer
  const [protectedStakeRaw, setProtectedStakeRaw] = React.useState("20");
  const [bonusConvPct, setBonusConvPct] = React.useState("60");
  const [protectedSharpPct, setProtectedSharpPct] = React.useState("56.5");

  const promoProb = Math.max(0.5, Math.min(0.999, (Number(promoProbPct) || 80) / 100));
  const compProb = Math.max(0.45, Math.min(0.75, (Number(companionProbPct) || 56.5) / 100));
  const tacoStake = Math.max(1, Number(tacoStakeRaw) || 20);

  const tacoRows = React.useMemo(
    () =>
      compareTacoPairings({
        promoWinProb: promoProb,
        companionWinProb: compProb,
        companionProbs: useTodayLegs && todaySharpProbs.length > 0 ? todaySharpProbs.map((x) => x.prob) : undefined,
        stake: tacoStake,
        platform,
      }),
    [promoProb, compProb, useTodayLegs, todaySharpProbs, tacoStake, platform],
  );

  const protectedStake = Math.max(1, Number(protectedStakeRaw) || 20);
  const bonusConv = Math.max(0.2, Math.min(0.95, (Number(bonusConvPct) || 60) / 100));
  const protectedSharp = Math.max(0.48, Math.min(0.68, (Number(protectedSharpPct) || 56.5) / 100));

  const protectedRows = React.useMemo(
    () =>
      compareProtectedPlayStrategies({
        sharpLegProb: protectedSharp,
        stake: protectedStake,
        bonusConversionRate: bonusConv,
      }),
    [protectedSharp, protectedStake, bonusConv],
  );

  return (
    <div className="grid gap-6 lg:grid-cols-2">
      {/* Card 1: Taco Tuesday / Free Square / Gimme Pick Optimizer */}
      <Card className="border-success/35">
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <Gift className="h-4 w-4 text-success" />
            Taco Tuesday &amp; Discount Square Optimizer
          </CardTitle>
          <CardDescription>
            Small bankrolls make 40–70% of early profit from promos. Enter the discounted square&apos;s true win % and
            your companion leg quality to find the highest-EV pairing structure.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
            <div className="flex items-center gap-1.5">
              {(["prizepicks", "underdog"] as const).map((p) => (
                <button
                  key={p}
                  type="button"
                  onClick={() => setPlatform(p)}
                  className={cn(
                    "rounded-md border px-2.5 py-1 font-mono text-[11px] transition-colors",
                    platform === p
                      ? "border-success/50 bg-success/15 text-foreground"
                      : "border-border text-muted-foreground hover:text-foreground",
                  )}
                >
                  {p === "prizepicks" ? "PrizePicks" : "Underdog"}
                </button>
              ))}
            </div>
            <div className="flex flex-wrap gap-1.5">
              <button
                type="button"
                onClick={() => setPromoProbPct("80")}
                className="rounded border border-border bg-muted px-2 py-0.5 font-mono text-[11px] text-body hover:text-foreground"
              >
                Taco (~80%)
              </button>
              <button
                type="button"
                onClick={() => setPromoProbPct("99")}
                className="rounded border border-border bg-muted px-2 py-0.5 font-mono text-[11px] text-body hover:text-foreground"
              >
                Free Square (99%)
              </button>
            </div>
          </div>

          <div className="grid grid-cols-3 gap-3">
            <div>
              <label htmlFor="promo-prob" className="kicker block">
                Promo Win %
              </label>
              <input
                id="promo-prob"
                name="promoProbPct"
                type="number"
                step="0.5"
                min="55"
                max="99.9"
                value={promoProbPct}
                onChange={(e) => setPromoProbPct(e.target.value)}
                className="mt-1 w-full rounded-lg border border-elevated-border bg-input px-3 py-2 font-mono text-sm text-foreground"
              />
            </div>
            <div>
              <label htmlFor="companion-prob" className="kicker block">
                Companion Win %
              </label>
              <input
                id="companion-prob"
                name="companionProbPct"
                type="number"
                step="0.1"
                min="48"
                max="70"
                disabled={useTodayLegs && todaySharpProbs.length > 0}
                value={companionProbPct}
                onChange={(e) => setCompanionProbPct(e.target.value)}
                className="mt-1 w-full rounded-lg border border-elevated-border bg-input px-3 py-2 font-mono text-sm text-foreground disabled:opacity-50"
              />
            </div>
            <div>
              <label htmlFor="taco-stake" className="kicker block">
                Promo Cap ($)
              </label>
              <input
                id="taco-stake"
                name="tacoStake"
                type="number"
                step="1"
                min="1"
                value={tacoStakeRaw}
                onChange={(e) => setTacoStakeRaw(e.target.value)}
                className="mt-1 w-full rounded-lg border border-elevated-border bg-input px-3 py-2 font-mono text-sm text-foreground"
              />
            </div>
          </div>

          {todaySharpProbs.length > 0 && (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-success/25 bg-success/[0.05] px-3 py-2 text-xs">
              <span className="text-body">
                <strong>{todaySharpProbs.length}</strong> live sharp leg(s) loaded from today&apos;s Scanner.
              </span>
              <Button
                type="button"
                size="xs"
                variant={useTodayLegs ? "default" : "secondary"}
                onClick={() => setUseTodayLegs((v) => !v)}
              >
                <Sparkles className="h-3 w-3" />
                {useTodayLegs ? "Using today's legs ✓" : "Load today's sharp legs"}
              </Button>
            </div>
          )}

          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs tabular-nums">
              <thead>
                <tr className="border-b border-border text-[11px] text-muted-foreground">
                  <th className="py-1.5 pr-2 font-medium">Slip Type</th>
                  <th className="px-2 py-1.5 font-medium">Payouts</th>
                  <th className="px-2 py-1.5 text-right font-medium">Cash %</th>
                  <th className="px-2 py-1.5 text-right font-medium">EV %</th>
                  <th className="pl-2 py-1.5 text-right font-medium">Expected $</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border/60">
                {tacoRows.map((row) => (
                  <tr
                    key={row.id}
                    className={cn(row.best ? "bg-success/[0.08]" : "hover:bg-surface-subtle/40")}
                  >
                    <td className="py-2 pr-2 font-medium text-foreground">
                      <span>{row.label}</span>
                      {row.best && (
                        <Badge variant="success" className="ml-1.5 px-1.5 py-0 text-[9px]">
                          BEST
                        </Badge>
                      )}
                    </td>
                    <td className="px-2 py-2 font-mono text-[11px] text-muted-foreground">{row.payoutSummary}</td>
                    <td className="px-2 py-2 text-right font-mono text-muted-foreground">
                      {(row.pAnyCash * 100).toFixed(1)}%
                    </td>
                    <td
                      className={cn(
                        "px-2 py-2 text-right font-mono font-bold",
                        row.ev >= 0 ? "text-success" : "text-danger",
                      )}
                    >
                      {row.ev >= 0 ? "+" : ""}
                      {(row.ev * 100).toFixed(1)}%
                    </td>
                    <td
                      className={cn(
                        "pl-2 py-2 text-right font-mono font-bold",
                        row.dollarEv >= 0 ? "text-success" : "text-danger",
                      )}
                    >
                      {row.dollarEv >= 0 ? "+" : "-"}${Math.abs(row.dollarEv).toFixed(2)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </CardContent>
      </Card>

      {/* Card 2: Flex Friday Protected Play Optimizer */}
      <Card className="border-primary/35">
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <ShieldCheck className="h-4 w-4 text-primary" />
            Flex Friday Protected Play Optimizer
          </CardTitle>
          <CardDescription>
            When losses refund as Bonus Lineup credit (~60% cash value via +EV 5/6-Flex conversion), maximizing upside
            variance (6-Flex, 6-Power, or 1 selective Demon) captures far more expected dollars than playing safe.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="grid grid-cols-3 gap-3">
            <div>
              <label htmlFor="prot-stake" className="kicker block">
                Protected Cap ($)
              </label>
              <input
                id="prot-stake"
                name="protectedStake"
                type="number"
                step="1"
                min="1"
                value={protectedStakeRaw}
                onChange={(e) => setProtectedStakeRaw(e.target.value)}
                className="mt-1 w-full rounded-lg border border-elevated-border bg-input px-3 py-2 font-mono text-sm text-foreground"
              />
            </div>
            <div>
              <label htmlFor="bonus-conv" className="kicker block">
                Bonus Value (%)
              </label>
              <input
                id="bonus-conv"
                name="bonusConvPct"
                type="number"
                step="5"
                min="30"
                max="85"
                value={bonusConvPct}
                onChange={(e) => setBonusConvPct(e.target.value)}
                className="mt-1 w-full rounded-lg border border-elevated-border bg-input px-3 py-2 font-mono text-sm text-foreground"
              />
            </div>
            <div>
              <label htmlFor="prot-sharp" className="kicker block">
                Sharp Leg %
              </label>
              <input
                id="prot-sharp"
                name="protectedSharpPct"
                type="number"
                step="0.1"
                min="50"
                max="65"
                value={protectedSharpPct}
                onChange={(e) => setProtectedSharpPct(e.target.value)}
                className="mt-1 w-full rounded-lg border border-elevated-border bg-input px-3 py-2 font-mono text-sm text-foreground"
              />
            </div>
          </div>

          <div className="space-y-2.5 tabular-nums">
            {protectedRows.map((row) => (
              <div
                key={row.id}
                className={cn(
                  "rounded-xl border p-3 text-xs",
                  row.best
                    ? "border-success/50 bg-success/[0.08]"
                    : "border-border bg-background/75",
                )}
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5 font-semibold text-foreground">
                    {row.best && <Flame className="h-3.5 w-3.5 text-success" />}
                    <span>{row.label}</span>
                    {row.best && (
                      <Badge variant="success" className="px-1.5 py-0 text-[9px]">
                        HIGHEST EV
                      </Badge>
                    )}
                  </div>
                  <div className="font-mono text-sm font-bold text-success">
                    +${row.dollarEvProtected.toFixed(2)}{" "}
                    <span className="text-[11px] font-semibold">
                      (+{(row.evProtected * 100).toFixed(1)}% EV)
                    </span>
                  </div>
                </div>
                <p className="mt-0.5 text-[11px] text-muted-foreground">{row.subtitle}</p>
                <div className="mt-2 flex flex-wrap items-center gap-3 border-t border-border/60 pt-1.5 font-mono text-[11px] text-muted-foreground">
                  <span>Raw EV: {row.evRaw >= 0 ? "+" : ""}{(row.evRaw * 100).toFixed(1)}%</span>
                  <span>Refund chance: {(row.pRefundTriggered * 100).toFixed(0)}%</span>
                  <span>Avg bonus credit: ${row.expectedBonusCredit.toFixed(2)}</span>
                </div>
              </div>
            ))}
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
