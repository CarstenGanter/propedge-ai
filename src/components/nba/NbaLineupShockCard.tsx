"use client";

import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { AlertTriangle, Check, Flame, Loader2, RefreshCcw, Users, Zap } from "lucide-react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { fetchNbaSlateAction, refreshNbaInjuriesAction } from "@/server/actions/nba";
import type { NbaLineupShockAlert } from "@/lib/nba/lineupShock";
import { cn } from "@/lib/utils/cn";

function formatTipCountdown(minutes: number): string {
  if (minutes <= 0) return "Tipping now";
  if (minutes < 60) return `${minutes}m to tip`;
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return m > 0 ? `${h}h ${m}m to tip` : `${h}h to tip`;
}

export function NbaLineupShockCard({
  alerts,
  oddsConfigured,
  compact = false,
}: {
  alerts: NbaLineupShockAlert[];
  oddsConfigured: boolean;
  /** Compact mode for the Home Dashboard: hides when 0 alerts and caps at 3 games. */
  compact?: boolean;
}) {
  const router = useRouter();
  const [confirmEventId, setConfirmEventId] = React.useState<string | null>(null);
  const [snipingId, setSnipingId] = React.useState<string | null>(null);
  const [refreshing, setRefreshing] = React.useState(false);
  const [feedback, setFeedback] = React.useState<{ kind: "ok" | "err"; text: string } | null>(null);

  if (compact && alerts.length === 0) return null;

  const visible = compact ? alerts.slice(0, 3) : alerts.slice(0, 8);
  const hotCount = alerts.filter((a) => a.urgency === "hot").length;
  const starOutCount = alerts.filter((a) => a.urgency === "star_out").length;
  const gtdCount = alerts.filter((a) => a.urgency === "gtd_watch").length;

  async function handleRefresh() {
    setRefreshing(true);
    setFeedback(null);
    try {
      const r = await refreshNbaInjuriesAction();
      setFeedback({
        kind: "ok",
        text: `Checked live ESPN NBA injuries (${r.out} Out/Doubtful, ${r.questionable} GTD${r.changes > 0 ? ` · ${r.changes} new status change(s) logged` : ""}). 0 credits used.`,
      });
      router.refresh();
    } finally {
      setRefreshing(false);
    }
  }

  async function handleSnipe(alert: NbaLineupShockAlert) {
    setSnipingId(alert.eventId);
    setConfirmEventId(null);
    setFeedback(null);
    try {
      const res = await fetchNbaSlateAction(alert.date, {
        markets: alert.recommendedMarkets,
        maxGames: 1,
        selectedGameIds: [alert.eventId],
        allowRefetch: true,
      });
      if (res.skipped || res.error) {
        setFeedback({ kind: "err", text: res.reason ?? res.error ?? "Snipe skipped." });
      } else {
        setFeedback({
          kind: "ok",
          text: `Sniped ${alert.awayAbbr} @ ${alert.homeAbbr}: imported ${res.propsImported} props (${res.creditsRemaining ?? "—"} credits left). Check the PrizePicks Scanner below!`,
        });
      }
      router.refresh();
    } finally {
      setSnipingId(null);
    }
  }

  if (alerts.length === 0) {
    return (
      <Card className="border-border bg-card/70">
        <CardHeader className="pb-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <CardTitle className="flex items-center gap-2 text-sm">
              <Flame className="h-4 w-4 text-muted-foreground" />
              NBA Star-Out Lineup Shock Radar (0 credits)
            </CardTitle>
            <Button type="button" size="xs" variant="secondary" disabled={refreshing} onClick={handleRefresh}>
              <RefreshCcw className={cn("h-3 w-3", refreshing && "animate-spin")} />
              {refreshing ? "Checking…" : "Check live injuries"}
            </Button>
          </div>
          <CardDescription className="text-xs">
            No high-usage stars or starters flagged Out/GTD on upcoming games right now. Check again 30–60 min before
            tipoff — ESPN updates are logged automatically every 15 minutes at 0 credit cost.
          </CardDescription>
        </CardHeader>
        {feedback && (
          <CardContent className="pt-0">
            <p className={cn("text-xs", feedback.kind === "ok" ? "text-success" : "text-danger")}>{feedback.text}</p>
          </CardContent>
        )}
      </Card>
    );
  }

  return (
    <Card
      className={cn(
        hotCount > 0
          ? "border-danger/50 bg-gradient-to-br from-danger/[0.08] via-card to-card"
          : "border-warning/40 bg-gradient-to-br from-warning/[0.06] via-card to-card",
      )}
    >
      <CardHeader className="pb-3">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div>
            <CardTitle className="flex flex-wrap items-center gap-2 text-sm sm:text-base">
              <Flame className={cn("h-4 w-4", hotCount > 0 ? "text-danger animate-pulse" : "text-warning")} />
              <span>NBA Star-Out Lineup Shock Alert</span>
              {hotCount > 0 && (
                <Badge variant="danger" className="font-mono text-[10px]">
                  {hotCount} JUST RULED OUT
                </Badge>
              )}
              {starOutCount > 0 && (
                <Badge variant="warning" className="font-mono text-[10px]">
                  {starOutCount} STAR OUT
                </Badge>
              )}
              {gtdCount > 0 && (
                <Badge variant="outline" className="font-mono text-[10px]">
                  {gtdCount} GTD WATCH
                </Badge>
              )}
            </CardTitle>
            <CardDescription className="mt-1 text-xs">
              PrizePicks often lags 5–15 min behind sportsbooks after a star is ruled Out. Snipe just that 1 game for{" "}
              <strong>3 credits</strong> (Points, Rebounds, Assists) instead of pulling the whole slate.
            </CardDescription>
          </div>
          <div className="flex items-center gap-1.5">
            <Button type="button" size="xs" variant="secondary" disabled={refreshing} onClick={handleRefresh}>
              <RefreshCcw className={cn("h-3 w-3", refreshing && "animate-spin")} />
              {refreshing ? "Checking…" : "Check injuries (0 cr)"}
            </Button>
            {compact && (
              <Button asChild size="xs" variant="outline">
                <Link href="/nba">Open NBA →</Link>
              </Button>
            )}
          </div>
        </div>
      </CardHeader>

      <CardContent className="space-y-3">
        <div className="grid gap-2.5 sm:grid-cols-2 lg:grid-cols-3 text-xs tabular-nums">
          {visible.map((alert) => {
            const isHot = alert.urgency === "hot";
            const isConfirming = confirmEventId === alert.eventId;
            const isSniping = snipingId === alert.eventId;
            const credits = alert.recommendedMarkets.length;

            return (
              <div
                key={alert.eventId}
                className={cn(
                  "flex flex-col justify-between gap-2.5 rounded-xl border bg-background/85 p-3.5",
                  isHot ? "border-danger/50 shadow-sm shadow-danger/10" : "border-border-strong",
                )}
              >
                <div className="space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-mono text-xs font-bold text-foreground">
                      {alert.awayAbbr} @ {alert.homeAbbr}
                    </span>
                    <span className="font-mono text-[11px] text-muted-foreground">
                      {formatTipCountdown(alert.minutesToTipoff)}
                    </span>
                  </div>

                  {/* Shocked players list */}
                  <div className="space-y-1.5">
                    {alert.players.slice(0, 3).map((p) => (
                      <div key={`${p.teamName}-${p.playerName}`} className="rounded-lg border border-border/70 bg-card/70 px-2.5 py-1.5">
                        <div className="flex flex-wrap items-center justify-between gap-1">
                          <span className="font-semibold text-foreground">
                            {p.playerName}
                            {p.position ? <span className="ml-1 font-mono text-[10px] text-muted-foreground">({p.position})</span> : null}
                          </span>
                          <span
                            className={cn(
                              "rounded px-1.5 py-0.5 font-mono text-[10px] font-bold uppercase",
                              p.freshFlip
                                ? "bg-danger/20 text-danger"
                                : p.status === "questionable"
                                  ? "bg-warning/15 text-warning"
                                  : "bg-danger/15 text-danger",
                            )}
                          >
                            {p.freshFlip ? "JUST OUT" : p.status}
                          </span>
                        </div>
                        <div className="mt-0.5 flex flex-wrap items-center gap-1.5 font-mono text-[10px] text-muted-foreground">
                          <span className="uppercase text-foreground/80">
                            {p.tier === "star" ? "★ Star" : p.tier === "starter" ? "Starter" : "Rotation"}
                          </span>
                          {p.baselinePts != null && <span>~{p.baselinePts.toFixed(1)} PTS</span>}
                          {p.baselinePra != null && <span>~{p.baselinePra.toFixed(1)} PRA</span>}
                          {p.minutesSinceFlip != null && (
                            <span className={p.freshFlip ? "text-danger font-semibold" : undefined}>
                              · {p.fromStatus ? `${p.fromStatus}→${p.status} ` : ""}
                              {p.minutesSinceFlip}m ago
                            </span>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>

                  {/* Beneficiaries */}
                  {alert.beneficiaries.length > 0 && (
                    <div className="flex items-start gap-1.5 text-[11px] text-muted-foreground">
                      <Users className="mt-0.5 h-3 w-3 shrink-0 text-success" />
                      <span>
                        <span className="font-medium text-foreground/85">Usage boost:</span>{" "}
                        {alert.beneficiaries
                          .slice(0, 3)
                          .map((b) =>
                            b.baselinePts != null ? `${b.playerName} (${b.baselinePts.toFixed(0)}p)` : b.playerName,
                          )
                          .join(", ")}
                      </span>
                    </div>
                  )}
                </div>

                {/* Action footer */}
                <div className="flex items-center justify-between gap-2 border-t border-border pt-2">
                  {alert.fetchedAfterFlip ? (
                    <span className="inline-flex items-center gap-1 font-mono text-[10px] text-success">
                      <Check className="h-3 w-3" /> Pulled post-news
                    </span>
                  ) : (
                    <span className="inline-flex items-center gap-1 font-mono text-[10px] text-warning">
                      <AlertTriangle className="h-3 w-3" /> Pre-news / unpulled
                    </span>
                  )}

                  {isConfirming ? (
                    <div className="flex items-center gap-1">
                      <Button
                        type="button"
                        size="xs"
                        disabled={!oddsConfigured || isSniping}
                        onClick={() => handleSnipe(alert)}
                        className="bg-emerald-500 font-semibold text-black hover:bg-emerald-400"
                      >
                        Confirm {credits} cr
                      </Button>
                      <Button type="button" size="xs" variant="ghost" onClick={() => setConfirmEventId(null)}>
                        Cancel
                      </Button>
                    </div>
                  ) : (
                    <Button
                      type="button"
                      size="xs"
                      variant={isHot && !alert.fetchedAfterFlip ? "default" : "secondary"}
                      disabled={!oddsConfigured || snipingId !== null}
                      onClick={() => setConfirmEventId(alert.eventId)}
                      className={
                        isHot && !alert.fetchedAfterFlip
                          ? "bg-emerald-500 font-semibold text-black hover:bg-emerald-400"
                          : undefined
                      }
                    >
                      {isSniping ? <Loader2 className="h-3 w-3 animate-spin" /> : <Zap className="h-3 w-3" />}
                      {isSniping
                        ? "Sniping…"
                        : alert.fetchedAfterFlip
                          ? `Re-snipe (${credits} cr)`
                          : `Snipe game (${credits} cr)`}
                    </Button>
                  )}
                </div>
              </div>
            );
          })}
        </div>

        {feedback && (
          <p className={cn("text-xs font-medium", feedback.kind === "ok" ? "text-success" : "text-danger")}>
            {feedback.text}
          </p>
        )}
      </CardContent>
    </Card>
  );
}
