"use client";

import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Activity, Calculator, CalendarDays, ChevronLeft, ChevronRight, RefreshCcw, Sparkles, Target } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { EmptyState, PageHeader, StatCard } from "@/components/common";
import { PickCard } from "@/components/PickCard";
import { PrizePicksScannerCard } from "@/components/PrizePicksScannerCard";
import { UnderdogLineTable } from "@/components/nfl/UnderdogLineTable";
import { NflSlipsPanel } from "@/components/nfl/NflSlipsPanel";
import { NbaFetchButton } from "./NbaFetchButton";
import { NbaGameCard } from "./NbaGameCard";
import { NbaLineupShockCard } from "./NbaLineupShockCard";
import { addNbaPropToBoardAction, generateNbaPicksAction, refreshNbaInjuriesAction } from "@/server/actions/nba";
import { formatSlate } from "@/lib/utils/dates";
import type { NbaGamedayData } from "@/lib/nba/gameday";
import type { PrizePicksEdge } from "@/lib/prizePicksScanner";

export function NbaGamedayView({ data }: { data: NbaGamedayData }) {
  const router = useRouter();
  const [pending, startTransition] = React.useTransition();
  const [busy, setBusy] = React.useState<"rank" | "injuries" | "add" | null>(null);
  const [addingId, setAddingId] = React.useState<string | null>(null);
  const [msg, setMsg] = React.useState<string | null>(null);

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

  function addEdgeToBoard(edge: PrizePicksEdge) {
    setBusy("add");
    setAddingId(edge.propId);
    setMsg(null);
    startTransition(async () => {
      const r = await addNbaPropToBoardAction(edge.propId, {
        line: edge.prizePicksLine,
        direction: edge.direction,
      });
      setMsg(
        r.ok
          ? `Added ${edge.playerName} ${edge.direction === "OVER" ? "More" : "Less"} ${edge.prizePicksLine} ${edge.propType} to the board.`
          : r.error ?? "Could not add prop.",
      );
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

      {/* NBA Star-Out Lineup Shock Alert — 1-click 3-credit game sniper */}
      <NbaLineupShockCard alerts={data.lineupShocks} oddsConfigured={s.oddsConfigured} />

      {/* General NBA Injury Watch — remaining games with rotation injuries */}
      {injuredUpcoming.length > 0 && data.lineupShocks.length === 0 && (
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

      <PrizePicksScannerCard
        sportLabel="NBA"
        edges={data.prizePicksEdges}
        totalProps={data.pendingPropCount}
        pending={pending}
        addingId={addingId}
        onAddToBoard={addEdgeToBoard}
      />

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
            <NflSlipsPanel picks={allPicks} date={data.date} defaultStake={s.defaultStake} sportLabel="NBA" />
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
