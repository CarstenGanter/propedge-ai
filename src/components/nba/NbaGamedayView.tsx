"use client";

import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Activity, Calculator, CalendarDays, ChevronLeft, ChevronRight, Plus, RefreshCcw, Sparkles, Target } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { EmptyState, PageHeader, StatCard } from "@/components/common";
import { PickCard } from "@/components/PickCard";
import { UnderdogLineTable } from "@/components/nfl/UnderdogLineTable";
import { NflSlipsPanel } from "@/components/nfl/NflSlipsPanel";
import { NbaFetchButton } from "./NbaFetchButton";
import { NbaGameCard } from "./NbaGameCard";
import { addNbaPropToBoardAction, generateNbaPicksAction, refreshNbaInjuriesAction } from "@/server/actions/nba";
import { PRIZEPICKS_FIVE_FLEX_BAR, PRIZEPICKS_LEG_BAR, valueVerdict } from "@/lib/analysis/pickemMath";
import { cn } from "@/lib/utils/cn";
import { formatSlate } from "@/lib/utils/dates";
import type { NbaGamedayData } from "@/lib/nba/gameday";

export function NbaGamedayView({ data }: { data: NbaGamedayData }) {
  const router = useRouter();
  const [pending, startTransition] = React.useTransition();
  const [busy, setBusy] = React.useState<"rank" | "injuries" | "add" | null>(null);
  const [addingId, setAddingId] = React.useState<string | null>(null);
  const [ppMode, setPpMode] = React.useState<"flex5" | "power5">("flex5");
  const [msg, setMsg] = React.useState<string | null>(null);

  const ppBar = ppMode === "flex5" ? PRIZEPICKS_FIVE_FLEX_BAR : PRIZEPICKS_LEG_BAR;
  const visiblePpEdges = data.prizePicksEdges.filter((e) =>
    ppMode === "flex5" ? valueVerdict(e.flexValue) === "edge" : valueVerdict(e.value) === "edge",
  );

  const allPicks = data.games.flatMap((g) => g.picks).concat(data.unmatchedPicks);
  const s = data.settings;
  const injuredUpcoming = data.games
    .filter((g) => !g.started && (g.injuries.outCount > 0 || g.injuries.gtdCount > 0))
    .sort((a, b) => b.injuries.outCount - a.injuries.outCount || b.injuries.gtdCount - a.injuries.gtdCount);

  function refreshInjuries() {
    setBusy("injuries");
    setMsg(null);
    startTransition(async () => {
      const r = await refreshNbaInjuriesAction();
      setMsg(`Refreshed ESPN NBA injuries (${r.out} Out/Doubtful, ${r.questionable} GTD league-wide). 0 credits used.`);
      setBusy(null);
      router.refresh();
    });
  }

  function regenerate() {
    setBusy("rank");
    setMsg(null);
    startTransition(async () => {
      const r = await generateNbaPicksAction(data.date);
      const filtered = r.filtered.length
        ? ` Filtered: ${r.filtered.map((f) => `${f.count} ${f.reason}`).join(", ")}.`
        : "";
      setMsg(`Re-ranked ${r.created} NBA pick(s) from ${r.evaluated} stored prop(s).${filtered} No credits used.`);
      setBusy(null);
      router.refresh();
    });
  }

  function addEdgeToBoard(propId: string) {
    setBusy("add");
    setAddingId(propId);
    setMsg(null);
    startTransition(async () => {
      const r = await addNbaPropToBoardAction(propId);
      setMsg(r.ok ? "Added NBA prop to the board (no credits used)." : r.error ?? "Could not add prop.");
      setAddingId(null);
      setBusy(null);
      router.refresh();
    });
  }

  return (
    <div className="space-y-6">
      <PageHeader
        kicker={`NBA · ${formatSlate(data.date)}`}
        title="NBA Pick'em Gameday"
        meta={
          <>
            {data.isToday && <Badge variant="success">Tonight</Badge>}
            <Badge variant="outline" className="font-mono text-[11px]">
              8-Book + Underdog + PrizePicks
            </Badge>
          </>
        }
        description="Daily NBA pick'em board with credit-safe game caps, 3-book exact-line consensus, and automatic PrizePicks fixed-payout edge scanning. Re-ranking NBA never touches your NFL board."
        actions={
          <nav aria-label="NBA Slates" className="flex flex-wrap items-center gap-1">
            <Button asChild variant="ghost" size="sm" disabled={!data.prevDate}>
              <Link href={data.prevDate ? `/nba?date=${data.prevDate}` : "#"} aria-disabled={!data.prevDate}>
                <ChevronLeft className="h-4 w-4" /> Prev night
              </Link>
            </Button>
            <Button asChild variant="ghost" size="sm">
              <Link href="/nba">
                <CalendarDays className="h-4 w-4" /> Tonight
              </Link>
            </Button>
            <Button asChild variant="ghost" size="sm" disabled={!data.nextDate}>
              <Link href={data.nextDate ? `/nba?date=${data.nextDate}` : "#"} aria-disabled={!data.nextDate}>
                Next night <ChevronRight className="h-4 w-4" />
              </Link>
            </Button>
          </nav>
        }
      />

      {/* Slate Summary KPIs */}
      <section aria-label="NBA slate summary" className="grid grid-cols-2 gap-3 sm:grid-cols-4 sm:gap-4">
        <StatCard label={data.games.length === 1 ? "NBA game" : "NBA games"} value={data.games.length} />
        <StatCard label="NBA picks on board" value={data.pickCount} accent={data.pickCount > 0 ? "primary" : "muted"} />
        <StatCard
          label="PrizePicks +EV"
          value={data.prizePicksEdges.length}
          accent={data.prizePicksEdges.length > 0 ? "success" : "muted"}
        />
        <StatCard label="Odds API credits left" value={data.credits ? data.credits.remaining : "—"} />
      </section>

      {/* Credit-Safe Action Bar */}
      <div className="flex flex-wrap items-start justify-between gap-3 rounded-xl border border-border bg-card/80 p-3.5">
        <NbaFetchButton
          date={data.date}
          disabled={data.games.length === 0 || !s.oddsConfigured}
          games={data.games}
        />
        <div className="flex flex-wrap items-center gap-2">
          <Button variant="secondary" onClick={refreshInjuries} disabled={pending}>
            <RefreshCcw className={busy === "injuries" && pending ? "h-4 w-4 animate-spin" : "h-4 w-4"} />
            {busy === "injuries" && pending ? "Checking…" : "Refresh injuries (free)"}
          </Button>
          <Button variant="outline" onClick={regenerate} disabled={pending || data.pendingPropCount === 0}>
            <Sparkles className="h-4 w-4" />
            {busy === "rank" && pending ? "Ranking…" : `Re-rank NBA (${data.pendingPropCount} props, free)`}
          </Button>
          <Button asChild variant="ghost" size="sm" className="text-muted-foreground hover:text-foreground">
            <Link href="/calculator">
              <Calculator className="h-4 w-4" /> EV Calculator
            </Link>
          </Button>
        </div>
      </div>

      {/* Free NBA Injury Watch — spot late scratches BEFORE spending Odds API credits */}
      {injuredUpcoming.length > 0 && (
        <Card className="border-warning/30 bg-warning/[0.04]">
          <CardHeader className="pb-3">
            <CardTitle className="flex flex-wrap items-center gap-2 text-sm">
              <Activity className="h-4 w-4 text-warning" />
              <span>Free NBA Injury Watch — Best Late-Scratch Targets (0 credits)</span>
            </CardTitle>
            <CardDescription className="text-xs">
              NBA pick&apos;em edges cluster 30–90 min before tipoff when starters sit and books move faster than
              PrizePicks/Underdog. Use <strong>Target games &amp; markets</strong> above to fetch only the games below.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3 text-xs">
              {injuredUpcoming.slice(0, 6).map((g) => {
                const outs = [...g.injuries.away, ...g.injuries.home].filter(
                  (i) => i.status === "out" || i.status === "doubtful",
                );
                const gtds = [...g.injuries.away, ...g.injuries.home].filter((i) => i.status === "questionable");
                return (
                  <div key={g.game.eventId} className="rounded-lg border border-border bg-background/80 p-3 space-y-1.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-mono font-semibold text-foreground">
                        {g.game.away.abbr || g.game.away.name} @ {g.game.home.abbr || g.game.home.name}
                      </span>
                      <div className="flex items-center gap-1">
                        {outs.length > 0 && (
                          <span className="rounded bg-danger/15 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-danger">
                            {outs.length} OUT
                          </span>
                        )}
                        {gtds.length > 0 && (
                          <span className="rounded bg-warning/15 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-warning">
                            {gtds.length} GTD
                          </span>
                        )}
                      </div>
                    </div>
                    {outs.length > 0 && (
                      <p className="truncate text-[11px] text-body" title={outs.map((o) => o.detail).join(" · ")}>
                        <span className="text-danger font-medium">Out:</span>{" "}
                        {outs
                          .slice(0, 3)
                          .map((o) => o.playerName)
                          .join(", ")}
                        {outs.length > 3 ? ` +${outs.length - 3}` : ""}
                      </p>
                    )}
                    {gtds.length > 0 && (
                      <p className="truncate text-[11px] text-muted-foreground" title={gtds.map((o) => o.detail).join(" · ")}>
                        <span className="text-warning font-medium">GTD:</span>{" "}
                        {gtds
                          .slice(0, 3)
                          .map((o) => o.playerName)
                          .join(", ")}
                        {gtds.length > 3 ? ` +${gtds.length - 3}` : ""}
                      </p>
                    )}
                  </div>
                );
              })}
            </div>
          </CardContent>
        </Card>
      )}

      {/* Status Notes */}
      {!s.oddsConfigured && (
        <Note tone="warning">No ODDS_API_KEY in .env — NBA props can only come from CSV/manual entry.</Note>
      )}
      {s.demoMode && (
        <Note tone="warning">Demo mode is on: turn it off in Settings for live ESPN game logs and injury feeds.</Note>
      )}
      {!s.enableWebResearch && !s.demoMode && (
        <Note tone="warning">Live web research is off — enable it in Settings for free ESPN NBA gamelogs &amp; injury reports.</Note>
      )}
      {msg && <Note>{msg}</Note>}

      {/* Slate-Wide NBA PrizePicks +EV Scanner (catches edges even if Underdog didn't carry the prop) */}
      {data.prizePicksEdges.length > 0 && (
        <Card className="border-success/35 bg-success/[0.04]">
          <CardHeader>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <CardTitle className="flex flex-wrap items-center gap-2 text-base">
                <span className="size-2 rounded-full bg-success animate-pulse" aria-hidden="true" />
                <span>NBA PrizePicks +EV Scanner ({visiblePpEdges.length})</span>
                <Badge variant="success" className="font-mono text-[11px]">
                  Clears {(ppBar * 100).toFixed(2)}% bar by +2%+
                </Badge>
              </CardTitle>
              <div className="flex items-center gap-1 text-xs">
                {(["flex5", "power5"] as const).map((m) => (
                  <button
                    key={m}
                    type="button"
                    onClick={() => setPpMode(m)}
                    className={cn(
                      "rounded-md border px-2.5 py-1 font-mono text-[11px] transition-colors",
                      ppMode === m
                        ? "border-success/50 bg-success/20 text-foreground"
                        : "border-border text-muted-foreground hover:text-foreground",
                    )}
                  >
                    {m === "flex5" ? "5-Flex (54.3%)" : "5-Power (54.9%)"}
                  </button>
                ))}
              </div>
            </div>
            <CardDescription>
              Reliable sportsbook consensus lines (&lt; 6h fresh) where PrizePicks&apos; fixed payout is mispriced —
              scanned across all {data.pendingPropCount} stored NBA props tonight.
            </CardDescription>
          </CardHeader>
          <CardContent>
            {visiblePpEdges.length === 0 ? (
              <p className="text-xs text-muted-foreground">
                No props clear 5-Power ({(PRIZEPICKS_LEG_BAR * 100).toFixed(2)}%) by +2%+; switch to 5-Flex (54.25%) to see {data.prizePicksEdges.length} flex-playable edge(s).
              </p>
            ) : (
            <div className="grid gap-2.5 sm:grid-cols-2 lg:grid-cols-3 tabular-nums">
              {visiblePpEdges.map((edge) => {
                const evPct = ((ppMode === "flex5" ? edge.flexValue : edge.value) - 1) * 100;
                return (
                  <div
                    key={edge.propId}
                    className="flex flex-col justify-between gap-2.5 rounded-xl border border-success/25 bg-background/85 p-3.5 text-xs"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="truncate text-sm font-semibold text-foreground">{edge.playerName}</div>
                        <div className="text-[11px] text-muted-foreground">
                          {edge.team} vs {edge.opponent}
                        </div>
                      </div>
                      <span className="shrink-0 rounded-md bg-success/15 px-2 py-0.5 font-mono text-xs font-bold text-success">
                        +{evPct.toFixed(1)}% EV
                      </span>
                    </div>

                    <div className="flex items-center justify-between font-mono text-xs">
                      <span className="font-semibold text-foreground">
                        {edge.direction === "OVER" ? "More" : "Less"} {edge.prizePicksLine} {edge.propType}
                      </span>
                      <span className="text-muted-foreground">Books {edge.booksLine}</span>
                    </div>

                    <div className="flex items-center justify-between border-t border-border pt-2">
                      <span className="font-mono text-[11px] text-success">
                        {(edge.prob * 100).toFixed(1)}% · {edge.source === "EXACT_LINE" ? "3-Book Exact" : "Curve"}
                      </span>
                      {edge.onBoard ? (
                        <span className="font-mono text-[11px] text-muted-foreground">On board ✓</span>
                      ) : (
                        <Button
                          type="button"
                          size="xs"
                          variant="secondary"
                          disabled={pending}
                          onClick={() => addEdgeToBoard(edge.propId)}
                        >
                          <Plus className="h-3 w-3" />
                          {addingId === edge.propId ? "Adding…" : "Add to board"}
                        </Button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
            )}
          </CardContent>
        </Card>
      )}

      {data.games.length === 0 ? (
        <EmptyState
          icon={<Target className="h-8 w-8" />}
          title="No NBA games on this date"
          description="Use Next night to jump to the next NBA slate. ESPN schedule lookup is free."
        />
      ) : (
        <div className="grid gap-5 lg:grid-cols-[1fr_380px]">
          <div className="space-y-4">
            <UnderdogLineTable picks={allPicks.filter((p) => p.status === "pending")} />
            {data.games.map((g) => (
              <NbaGameCard key={g.game.eventId} entry={g} profile={s.profile} date={data.date} />
            ))}
            {data.unmatchedPicks.length > 0 && (
              <div className="space-y-2">
                <h3 className="text-sm font-semibold text-muted-foreground">NBA picks not matched to a game</h3>
                {data.unmatchedPicks.map((p) => (
                  <PickCard key={p.id} pick={p} profile={s.profile} />
                ))}
              </div>
            )}
          </div>

          <div className="lg:sticky lg:top-20 lg:self-start">
            <NflSlipsPanel picks={allPicks} date={data.date} defaultStake={s.defaultStake} />
          </div>
        </div>
      )}
    </div>
  );
}

function Note({ children, tone = "info" }: { children: React.ReactNode; tone?: "info" | "warning" }) {
  return (
    <div
      className={
        tone === "warning"
          ? "rounded-xl border border-warning/25 bg-warning/5 px-4 py-2.5 text-sm text-warning"
          : "rounded-xl border border-primary/25 bg-primary/5 px-4 py-2.5 text-sm text-foreground/90"
      }
    >
      {children}
    </div>
  );
}
