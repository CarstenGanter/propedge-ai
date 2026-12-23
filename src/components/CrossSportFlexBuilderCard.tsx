"use client";

import * as React from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { AlertTriangle, Check, CheckCircle2, Copy, Layers, Sparkles, Target, Zap } from "lucide-react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  detectFlexCorrelationWarnings,
  hasTwoTeams,
  MIN_ENTRY,
  prizePicksFlexSlipEV,
  recommendedFlexStake,
  selectBestFlexSlip,
  type CrossSportPrizePicksEdge,
} from "@/lib/prizePicksFlexBuilder";
import { EDGE_SOURCE_LABEL } from "@/lib/prizePicksScanner";
import { prizePicksFlexMaxMultiplier } from "@/lib/settlement";
import { createPrizePicksFlexSlip } from "@/server/actions/parlays";
import { cn } from "@/lib/utils/cn";

export function CrossSportFlexBuilderCard({
  today,
  candidates,
  initialSelectedIds,
  totalScannedProps,
  scannedPropsBySport,
  currentBankroll,
  defaultStake,
}: {
  today: string;
  candidates: CrossSportPrizePicksEdge[];
  initialSelectedIds: string[];
  totalScannedProps: number;
  scannedPropsBySport: Record<string, number>;
  currentBankroll: number;
  defaultStake: number;
}) {
  const router = useRouter();
  const pathname = usePathname();
  const [selectedIds, setSelectedIds] = React.useState<string[]>(initialSelectedIds);
  const [placedReal, setPlacedReal] = React.useState(true);
  const [submitting, setSubmitting] = React.useState(false);
  const [copied, setCopied] = React.useState(false);
  const [feedback, setFeedback] = React.useState<{ kind: "ok" | "err"; text: string } | null>(null);

  // Sync selection whenever `router.refresh()` brings in fresh edges (e.g., right after sniping a game)
  // or drops started/stale props, so selectedIds never holds stale IDs.
  // Adjusted during render rather than in an effect, so no frame ever shows the old selection.
  const poolKey = `${candidates.map((c) => c.propId).join(",")}|${initialSelectedIds.join(",")}`;
  const [syncedPoolKey, setSyncedPoolKey] = React.useState(poolKey);
  if (syncedPoolKey !== poolKey) {
    setSyncedPoolKey(poolKey);
    const valid = new Set(candidates.map((c) => c.propId));
    const pruned = selectedIds.filter((id) => valid.has(id));
    setSelectedIds(pruned.length === 0 && initialSelectedIds.length > 0 ? initialSelectedIds : pruned);
  }

  const selectedEdges = React.useMemo(
    () => candidates.filter((c) => selectedIds.includes(c.propId)),
    [candidates, selectedIds],
  );

  // Live PrizePicks top multiplier (defaults to 10x for 5-Flex, 25x for 6-Flex, 6x for 4-Flex, 3x for 3-Flex,
  // editable to e.g. 9x when PrizePicks dynamically trims a slip).
  const defaultTopMult = selectedEdges.length >= 3 && selectedEdges.length <= 6
    ? prizePicksFlexMaxMultiplier(selectedEdges.length)
    : 10;
  const [multText, setMultText] = React.useState<string>(String(defaultTopMult));
  const [syncedTopMult, setSyncedTopMult] = React.useState(defaultTopMult);
  if (syncedTopMult !== defaultTopMult) {
    setSyncedTopMult(defaultTopMult);
    setMultText(String(defaultTopMult));
  }
  const parsedMult = Number(multText);
  const effectiveTopMult = Number.isFinite(parsedMult) && parsedMult > 1 ? parsedMult : defaultTopMult;

  const economics = React.useMemo(
    () =>
      selectedEdges.length >= 3 && selectedEdges.length <= 6
        ? prizePicksFlexSlipEV(
            selectedEdges.map((e) => ({ prob: e.prob, pPush: e.pPush })),
            { topMultiplier: effectiveTopMult },
          )
        : null,
    [selectedEdges, effectiveTopMult],
  );

  const kellyStake = React.useMemo(
    () => recommendedFlexStake(currentBankroll, economics?.quarterKellyFraction ?? 0),
    [currentBankroll, economics?.quarterKellyFraction],
  );

  // What the user typed, or null while the stake still follows the recommendation.
  const [typedStake, setTypedStake] = React.useState<string | null>(null);
  // With no bankroll left nothing is suggested: a bet already placed can still be logged by typing its stake.
  const bankrollEmpty = !(currentBankroll >= MIN_ENTRY);
  const stakeText = typedStake ?? (bankrollEmpty ? "" : String(kellyStake > 0 ? kellyStake : defaultStake));

  const parsedStake = Number(stakeText);
  const stakeValid = Number.isFinite(parsedStake) && parsedStake > 0;
  const stakePctOfBankroll = currentBankroll > 0 && stakeValid ? (parsedStake / currentBankroll) * 100 : 0;
  const overbetWarning = placedReal && currentBankroll > 0 && stakePctOfBankroll > 12;
  const negativeEvWarning = economics != null && economics.ev <= 0;

  const twoTeamsOk = hasTwoTeams(selectedEdges);
  const correlationNotes = React.useMemo(() => detectFlexCorrelationWarnings(selectedEdges), [selectedEdges]);
  const canSubmit = selectedEdges.length >= 3 && selectedEdges.length <= 6 && twoTeamsOk && stakeValid && !submitting;

  const sportMix = React.useMemo(() => {
    const counts: Record<string, number> = {};
    for (const e of selectedEdges) counts[e.sport] = (counts[e.sport] ?? 0) + 1;
    return Object.entries(counts)
      .map(([s, n]) => `${n} ${s}`)
      .join(" + ");
  }, [selectedEdges]);

  // Always show all currently selected edges even if a 2-team swap pulled one past index 12.
  const visibleCandidates = React.useMemo(() => {
    const head = candidates.slice(0, 12);
    const seen = new Set(head.map((c) => c.propId));
    const extras = selectedEdges.filter((e) => !seen.has(e.propId));
    return [...head, ...extras];
  }, [candidates, selectedEdges]);

  function toggle(propId: string) {
    setFeedback(null);
    setSelectedIds((prev) => {
      if (prev.includes(propId)) return prev.filter((id) => id !== propId);
      if (prev.length >= 6) return prev;
      return [...prev, propId];
    });
  }

  function quickSelect(targetLegs: 5 | 6) {
    setFeedback(null);
    const picked = selectBestFlexSlip(candidates, targetLegs).selected;
    setSelectedIds(picked.map((e) => e.propId));
  }

  async function handleCopy() {
    if (selectedEdges.length === 0) return;
    const text = selectedEdges
      .map(
        (e) =>
          `${e.sport} · ${e.playerName} — ${e.direction === "OVER" ? "More" : "Less"} ${e.prizePicksLine} ${e.propType}`,
      )
      .join("\n");
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      // ignore clipboard restrictions
    }
  }

  async function handleLogSlip() {
    if (!canSubmit) return;
    setSubmitting(true);
    setFeedback(null);
    try {
      const res = await createPrizePicksFlexSlip({
        legs: selectedEdges.map((e) => ({
          propId: e.propId,
          line: e.prizePicksLine,
          direction: e.direction,
        })),
        stake: parsedStake,
        payoutMultiplier: effectiveTopMult,
        placedReal,
        name: `PrizePicks ${selectedEdges.length}-Flex (${today})`,
        date: today,
      });
      if (!res.ok) {
        setFeedback({ kind: "err", text: res.error ?? "Could not save slip." });
      } else {
        setFeedback({
          kind: "ok",
          text: `Logged ${selectedEdges.length}-Flex slip ($${parsedStake.toFixed(2)}, ${effectiveTopMult}× top, ${placedReal ? "Real" : "Simulated"}).`,
        });
        router.refresh();
      }
    } catch (e) {
      setFeedback({ kind: "err", text: e instanceof Error ? e.message : "Could not save slip." });
    } finally {
      setSubmitting(false);
    }
  }

  // Empty state: zero fresh edges across NFL + NBA right now.
  if (candidates.length === 0) {
    const scannedNote =
      totalScannedProps > 0
        ? `Scanned ${totalScannedProps} upcoming props (${Object.entries(scannedPropsBySport)
            .map(([s, n]) => `${n} ${s}`)
            .join(", ")}) — none currently clear the 54.25% 5-Flex bar by +2%+.`
        : "No fresh (< 6h) upcoming NFL or NBA PrizePicks props are loaded yet.";
    return (
      <Card className="border-border-strong bg-card/80">
        <CardHeader className="pb-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <CardTitle className="flex items-center gap-2 text-base">
              <Layers className="h-4 w-4 text-primary" />
              Today&apos;s Best PrizePicks 5/6-Flex (Cross-Sport)
            </CardTitle>
            <div className="flex items-center gap-2">
              <Button asChild size="xs" variant="secondary">
                <Link href="/nba">
                  <Zap className="h-3 w-3" /> NBA Board
                </Link>
              </Button>
              <Button asChild size="xs" variant="outline">
                <Link href="/nfl">
                  <Target className="h-3 w-3" /> NFL Gameday
                </Link>
              </Button>
            </div>
          </div>
          <CardDescription>{scannedNote}</CardDescription>
        </CardHeader>
      </Card>
    );
  }

  return (
    <Card className="border-success/40 bg-gradient-to-br from-success/[0.06] via-card to-card">
      <CardHeader className="pb-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <CardTitle className="flex flex-wrap items-center gap-2 text-base sm:text-lg">
              <Sparkles className="h-4 w-4 text-success" />
              <span>Today&apos;s Best PrizePicks 5/6-Flex</span>
              <Badge
                variant={selectedEdges.length >= 5 && !negativeEvWarning ? "success" : "warning"}
                className="font-mono text-[11px]"
              >
                {selectedEdges.length >= 5
                  ? `${selectedEdges.length}-Flex ready (${sportMix})`
                  : `${candidates.length} edge${candidates.length === 1 ? "" : "s"} live · need ${Math.max(0, 5 - selectedEdges.length)} more for 5-Flex`}
              </Badge>
            </CardTitle>
            <CardDescription className="mt-1">
              Pools fresh (&lt; 6h) NFL + NBA PrizePicks edges into one slip (1 prop/player, 2+ teams) with exact
              whole-number push-reversion EV. Verify live top multiplier (e.g. 10× vs 9×) in PrizePicks before placing.
            </CardDescription>
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            <Button type="button" size="xs" variant="outline" onClick={() => quickSelect(5)}>
              Select best 5
            </Button>
            {candidates.length >= 6 && (
              <Button type="button" size="xs" variant="secondary" onClick={() => quickSelect(6)}>
                Best 6-Flex (54.2%)
              </Button>
            )}
            {selectedEdges.length > 0 && (
              <Button type="button" size="xs" variant="ghost" onClick={handleCopy}>
                <Copy className="h-3 w-3" /> {copied ? "Copied" : "Copy"}
              </Button>
            )}
          </div>
        </div>
      </CardHeader>

      <CardContent className="space-y-4">
        {/* Candidate Legs Grid */}
        <div className="grid gap-2.5 sm:grid-cols-2 lg:grid-cols-3 tabular-nums">
          {visibleCandidates.map((edge) => {
            const checked = selectedIds.includes(edge.propId);
            const evPct = (edge.flexValue - 1) * 100;
            const disabled = !checked && selectedIds.length >= 6;
            return (
              <button
                key={edge.propId}
                type="button"
                disabled={disabled}
                onClick={() => toggle(edge.propId)}
                className={cn(
                  "flex flex-col justify-between gap-2 rounded-xl border p-3 text-left text-xs transition-all",
                  checked
                    ? "border-success/60 bg-success/[0.10] shadow-sm shadow-success/10"
                    : "border-border bg-background/80 hover:border-border-strong",
                  disabled && "cursor-not-allowed opacity-50",
                )}
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5">
                      <span
                        className={cn(
                          "flex h-4 w-4 shrink-0 items-center justify-center rounded border text-[10px]",
                          checked
                            ? "border-success bg-success text-black"
                            : "border-border-strong bg-background",
                        )}
                      >
                        {checked && <Check className="h-3 w-3 stroke-[3]" />}
                      </span>
                      <span className="truncate text-sm font-semibold text-foreground">{edge.playerName}</span>
                    </div>
                    <div className="mt-0.5 pl-5.5 text-[11px] text-muted-foreground">
                      <span className="font-mono font-semibold text-foreground/80">{edge.sport}</span> · {edge.team} vs{" "}
                      {edge.opponent}
                    </div>
                  </div>
                  <span className="shrink-0 rounded-md bg-success/15 px-2 py-0.5 font-mono text-xs font-bold text-success">
                    +{evPct.toFixed(1)}%
                  </span>
                </div>

                <div className="flex items-center justify-between pl-5.5 font-mono text-xs">
                  <span className="font-semibold text-foreground">
                    {edge.direction === "OVER" ? "More" : "Less"} {edge.prizePicksLine} {edge.propType}
                  </span>
                  <span className="text-muted-foreground">Books {edge.booksLine}</span>
                </div>

                <div className="flex items-center justify-between border-t border-border/70 pt-1.5 pl-5.5 font-mono text-[11px]">
                  <span className="font-semibold text-success">{(edge.prob * 100).toFixed(1)}% win</span>
                  <div className="flex items-center gap-1">
                    <span
                      className={cn(
                        "rounded px-1.5 py-0.5 text-[10px]",
                        edge.source === "EXACT_LINE"
                          ? "bg-success/15 text-success"
                          : "bg-warning/15 text-warning",
                      )}
                    >
                      {EDGE_SOURCE_LABEL[edge.source]}
                    </span>
                    {edge.pPush > 0.01 && (
                      <span
                        className="rounded bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground"
                        title={`~${(edge.pPush * 100).toFixed(0)}% push chance (reverts slip down one tier)`}
                      >
                        Push {(edge.pPush * 100).toFixed(0)}%
                      </span>
                    )}
                  </div>
                </div>
              </button>
            );
          })}
        </div>

        {/* Live Slip Economics + One-Click Action Bar */}
        <div className="rounded-xl border border-border-strong bg-background/85 p-4">
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4 tabular-nums">
            <div>
              <p className="kicker">Push-Aware EV ({selectedEdges.length}-Flex)</p>
              <p
                className={cn(
                  "mt-0.5 font-mono text-lg font-bold",
                  economics == null
                    ? "text-muted-foreground"
                    : economics.ev > 0
                      ? "text-success"
                      : "text-danger",
                )}
              >
                {economics ? `${economics.ev >= 0 ? "+" : ""}${(economics.ev * 100).toFixed(1)}%` : "Pick 3–6 legs"}
              </p>
            </div>
            <div>
              <p className="kicker">Any Cash / Full Hit</p>
              <p className="mt-0.5 font-mono text-sm font-semibold text-foreground">
                {economics
                  ? `${(economics.pAnyCash * 100).toFixed(1)}% · ${(economics.pFullHit * 100).toFixed(1)}%`
                  : "—"}
              </p>
              {economics && economics.pAnyPush > 0.05 && (
                <p className="font-mono text-[10px] text-muted-foreground">
                  {(economics.pAnyPush * 100).toFixed(0)}% chance of ≥1 push
                </p>
              )}
            </div>
            <div>
              <p className="kicker">Avg Leg Win %</p>
              <p className="mt-0.5 font-mono text-sm font-semibold text-success">
                {economics ? `${(economics.avgLegProb * 100).toFixed(1)}%` : "—"}
              </p>
            </div>
            <div>
              <p className="kicker">Exact Quarter-Kelly</p>
              <p className="mt-0.5 font-mono text-sm font-semibold text-foreground">
                {kellyStake > 0 ? `$${kellyStake.toFixed(2)}` : "$0.00 (Pass)"}{" "}
                <span className="text-[11px] font-normal text-muted-foreground">
                  (bankroll ${currentBankroll.toFixed(0)})
                </span>
              </p>
            </div>
          </div>

          <div className="mt-4 flex flex-wrap items-center justify-between gap-3 border-t border-border pt-3">
            <div className="flex flex-wrap items-center gap-2.5">
              <label className="flex items-center gap-1.5 text-xs text-muted-foreground">
                <span>Stake ($)</span>
                <Input
                  type="number"
                  min={0.5}
                  step={0.5}
                  value={stakeText}
                  onChange={(e) => setTypedStake(e.target.value)}
                  className="h-8 w-20 font-mono text-xs"
                />
              </label>

              <label
                className="flex items-center gap-1.5 text-xs text-muted-foreground"
                title="Enter the exact top payout multiplier PrizePicks shows (e.g. 9 instead of 10 on adjusted slips)"
              >
                <span>Top (×)</span>
                <Input
                  type="number"
                  min={1.5}
                  step={0.5}
                  value={multText}
                  onChange={(e) => setMultText(e.target.value)}
                  className="h-8 w-16 font-mono text-xs"
                />
              </label>

              <div className="flex items-center gap-1 text-xs">
                {([true, false] as const).map((real) => (
                  <button
                    key={String(real)}
                    type="button"
                    onClick={() => setPlacedReal(real)}
                    className={cn(
                      "rounded-md border px-2.5 py-1 font-mono text-[11px] transition-colors",
                      placedReal === real
                        ? "border-primary/60 bg-primary/15 text-foreground"
                        : "border-border text-muted-foreground hover:text-foreground",
                    )}
                  >
                    {real ? "Real bet" : "Simulated"}
                  </button>
                ))}
              </div>
            </div>

            <Button
              type="button"
              size="sm"
              disabled={!canSubmit}
              onClick={handleLogSlip}
              className={cn(
                "font-semibold",
                negativeEvWarning
                  ? "bg-warning text-black hover:bg-warning/90"
                  : "bg-emerald-500 text-black hover:bg-emerald-400",
              )}
            >
              <CheckCircle2 className="h-4 w-4" />
              {submitting
                ? "Saving slip…"
                : `Log PrizePicks ${selectedEdges.length}-Flex (${effectiveTopMult}×)`}
            </Button>
          </div>

          {!twoTeamsOk && selectedEdges.length >= 2 && (
            <p className="mt-2 flex items-center gap-1.5 text-xs text-warning">
              <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
              PrizePicks requires players from at least 2 different teams (different games, or verified opposing teams).
            </p>
          )}
          {correlationNotes.map((note, idx) => (
            <p
              key={idx}
              className={cn(
                "mt-2 flex items-center gap-1.5 text-xs",
                note.kind === "negative" ? "text-danger" : "text-success",
              )}
            >
              <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
              {note.reason}
            </p>
          ))}
          {negativeEvWarning && (
            <p className="mt-2 flex items-center gap-1.5 text-xs text-danger">
              <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
              Push-aware EV is negative ({(economics.ev * 100).toFixed(1)}%) at {effectiveTopMult}× — consider swapping
              whole-number push legs, upgrading to a 6-Flex, or passing.
            </p>
          )}
          {bankrollEmpty && (
            <p className="mt-2 flex items-center gap-1.5 text-xs text-warning">
              <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
              Your bankroll is {currentBankroll < 0 ? "-" : ""}${Math.abs(currentBankroll).toFixed(2)}, so no stake is
              suggested. If you have deposited since, update the starting bankroll in Settings.
            </p>
          )}
          {overbetWarning && !negativeEvWarning && (
            <p className="mt-2 flex items-center gap-1.5 text-xs text-warning">
              <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
              Stake is {stakePctOfBankroll.toFixed(0)}% of your ${currentBankroll.toFixed(2)} bankroll — exact
              Quarter-Kelly suggests ${kellyStake.toFixed(2)} to survive normal Flex variance.
            </p>
          )}
          {feedback && (
            <p
              className={cn(
                "mt-2 text-xs font-medium",
                feedback.kind === "ok" ? "text-success" : "text-danger",
              )}
            >
              {feedback.text}{" "}
              {feedback.kind === "ok" && pathname !== "/parlays" && (
                <Link href="/parlays" className="underline underline-offset-2">
                  Open Parlays →
                </Link>
              )}
            </p>
          )}
        </div>
      </CardContent>
    </Card>
  );
}
