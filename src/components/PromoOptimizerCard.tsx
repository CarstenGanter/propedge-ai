"use client";

import * as React from "react";
import { Gift, ShieldCheck, Sparkles } from "lucide-react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { consensusSideProb } from "@/lib/analysis/marketConsensus";
import {
  bonusLineupValue,
  compareProtectedPlayStrategies,
  compareTacoPairings,
  TACO_TYPICAL_WIN_PROB,
} from "@/lib/analysis/promoMath";
import type { TacoProp } from "@/lib/tacoProps";
import { cn } from "@/lib/utils/cn";

const TYPICAL_TACO_PCT = String(Math.round(TACO_TYPICAL_WIN_PROB * 100));

export function PromoOptimizerCard({
  todaySharpProbs = [],
  tacoProps = [],
}: {
  /** Today's live PrizePicks Scanner companion leg win probs (0..1), if any are loaded. */
  todaySharpProbs?: { label: string; prob: number }[];
  /** Upcoming props whose Taco line the books' prices can value. */
  tacoProps?: TacoProp[];
}) {
  // Taco Tuesday / Free Square / Gimme Pick Optimizer
  const [platform, setPlatform] = React.useState<"prizepicks" | "underdog">("prizepicks");
  const [promoProbPct, setPromoProbPct] = React.useState(TYPICAL_TACO_PCT);
  // 50%: no edge claimed. Our own graded legs have not shown one yet.
  const [companionProbPct, setCompanionProbPct] = React.useState("50");
  const [tacoStakeRaw, setTacoStakeRaw] = React.useState("5");
  const [tacoName, setTacoName] = React.useState("");
  const [tacoLineRaw, setTacoLineRaw] = React.useState("");
  const [useTodayLegs, setUseTodayLegs] = React.useState(false);

  // Flex Friday Protected Play Optimizer
  const [protectedStakeRaw, setProtectedStakeRaw] = React.useState("5");
  const [protectedLegPct, setProtectedLegPct] = React.useState("50");

  const priceTaco = (name: string, lineRaw: string) => {
    const prop = tacoProps.find((x) => x.label === name);
    const line = Number(lineRaw);
    return prop && lineRaw !== "" && line > 0 ? consensusSideProb(prop.model, line, "OVER") : null;
  };
  const tacoProp = tacoProps.find((x) => x.label === tacoName);
  const tacoPrice = priceTaco(tacoName, tacoLineRaw);
  const setTaco = (name: string, lineRaw: string) => {
    setTacoName(name);
    setTacoLineRaw(lineRaw);
    const p = priceTaco(name, lineRaw);
    if (p != null) setPromoProbPct((p * 100).toFixed(1));
  };

  const promoProb = Math.max(0.5, Math.min(0.999, (Number(promoProbPct) || Number(TYPICAL_TACO_PCT)) / 100));
  const compProb = Math.max(0.45, Math.min(0.75, (Number(companionProbPct) || 50) / 100));
  const tacoStake = Math.max(1, Number(tacoStakeRaw) || 5);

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

  const protectedStake = Math.max(1, Number(protectedStakeRaw) || 5);
  const protectedLeg = Math.max(0.4, Math.min(0.68, (Number(protectedLegPct) || 50) / 100));
  const protectedRows = React.useMemo(
    () => compareProtectedPlayStrategies({ legProb: protectedLeg, stake: protectedStake }),
    [protectedLeg, protectedStake],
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
            A Taco lowers a player&apos;s line, so More hits more often. Enter that line to price it from today&apos;s sportsbook odds, then see
            which slip type gets the most out of it.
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
                onClick={() => setPromoProbPct(TYPICAL_TACO_PCT)}
                className="rounded border border-border bg-muted px-2 py-0.5 font-mono text-[11px] text-body hover:text-foreground"
              >
                Typical Taco ({TYPICAL_TACO_PCT}%)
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

          {tacoProps.length > 0 ? (
            <div className="grid grid-cols-3 gap-3">
              <div className="col-span-2">
                <label htmlFor="taco-player" className="kicker block">
                  Taco player and stat
                </label>
                <input
                  id="taco-player"
                  list="taco-props"
                  placeholder="Start typing a name"
                  value={tacoName}
                  onChange={(e) => setTaco(e.target.value, tacoLineRaw)}
                  className="mt-1 w-full rounded-lg border border-elevated-border bg-input px-3 py-2 text-sm text-foreground"
                />
                <datalist id="taco-props">
                  {tacoProps.map((x) => (
                    <option key={x.label} value={x.label} />
                  ))}
                </datalist>
              </div>
              <div>
                <label htmlFor="taco-line" className="kicker block">
                  Taco line
                </label>
                <input
                  id="taco-line"
                  type="number"
                  step="0.5"
                  min="0.5"
                  value={tacoLineRaw}
                  onChange={(e) => setTaco(tacoName, e.target.value)}
                  className="mt-1 w-full rounded-lg border border-elevated-border bg-input px-3 py-2 font-mono text-sm text-foreground"
                />
              </div>
              <p className="col-span-3 text-xs text-muted-foreground" aria-live="polite">
                {tacoPrice != null && tacoProp
                  ? `More than ${tacoLineRaw} hits about ${(tacoPrice * 100).toFixed(0)}% of the time; the books have the line at ${tacoProp.booksLine}. On past graded props these estimates ran about 2 points too high.`
                  : tacoProp
                    ? `The books have the line at ${tacoProp.booksLine}.`
                    : "Pick a player from the list to price the Taco."}
              </p>
            </div>
          ) : (
            <p className="text-xs text-muted-foreground">
              No upcoming props with fresh odds to price a Taco from. Fetch a slate first, or type a win % below.
            </p>
          )}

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
                <strong>{todaySharpProbs.length}</strong> leg(s) on today&apos;s Scanner priced by three or more books.
              </span>
              <Button
                type="button"
                size="xs"
                variant={useTodayLegs ? "default" : "secondary"}
                onClick={() => setUseTodayLegs((v) => !v)}
              >
                <Sparkles className="h-3 w-3" />
                {useTodayLegs ? "Using today's legs" : "Use today's legs"}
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
            Flex Friday Protected Play
          </CardTitle>
          <CardDescription>
            Opt in on the Rewards tab on a Friday. If the slip pays back less than you put in, the difference comes back as
            a Bonus Lineup. It works on Flex Plays only, up to the entry limit shown in the app.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label htmlFor="prot-stake" className="kicker block">
                Entry ($)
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
              <label htmlFor="prot-leg" className="kicker block">
                Win % per leg
              </label>
              <input
                id="prot-leg"
                name="protectedLegPct"
                type="number"
                step="0.5"
                min="40"
                max="68"
                value={protectedLegPct}
                onChange={(e) => setProtectedLegPct(e.target.value)}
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
                  row.best ? "border-success/50 bg-success/[0.08]" : "border-border bg-background/75",
                )}
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5 font-semibold text-foreground">
                    <span>{row.label}</span>
                    {row.best && (
                      <Badge variant="success" className="px-1.5 py-0 text-[9px]">
                        Best value
                      </Badge>
                    )}
                  </div>
                  <div className={cn("font-mono text-sm font-bold", row.evProtected >= 0 ? "text-success" : "text-danger")}>
                    {row.evProtected >= 0 ? "+" : "-"}${Math.abs(row.dollarEvProtected).toFixed(2)}{" "}
                    <span className="text-[11px] font-semibold">({(row.evProtected * 100).toFixed(1)}%)</span>
                  </div>
                </div>
                <p className="mt-0.5 text-[11px] text-muted-foreground">
                  Pays {row.payoutSummary}. Breaks even at {(row.breakEvenLeg * 100).toFixed(1)}% per leg.
                </p>
                <div className="mt-2 flex flex-wrap items-center gap-3 border-t border-border/60 pt-1.5 font-mono text-[11px] text-muted-foreground">
                  <span>Without the promo: {(row.evRaw * 100).toFixed(1)}%</span>
                  <span>Bonus comes back: {(row.pRefundTriggered * 100).toFixed(0)}%</span>
                  <span>Average bonus: ${row.expectedBonusCredit.toFixed(2)}</span>
                </div>
              </div>
            ))}
          </div>
          <p className="text-xs text-muted-foreground">
            Each $1 of Bonus Lineup is counted as {Math.round(bonusLineupValue(protectedLeg) * 100)}¢, its average return on a
            3-Pick Power with the same legs. These are long-run averages: a single slip loses most of the time.
          </p>
        </CardContent>
      </Card>
    </div>
  );
}
