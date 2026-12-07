"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { Download, Loader2, SlidersHorizontal, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { estimateNbaFetchAction, fetchNbaSlateAction } from "@/server/actions/nba";
import type { NbaFetchEstimate } from "@/lib/nba/ingest";
import type { NbaGamedayGame } from "@/lib/nba/gameday";
import { NBA_DEFAULT_MARKETS, NBA_DEFAULT_MAX_GAMES, NBA_MARKET_OPTIONS } from "@/lib/nba/slate";
import { cn } from "@/lib/utils/cn";

/**
 * Credit-safe two-step NBA fetch:
 * 1) Choose markets (default Points, Rebounds, Assists = 3) and either cap games or select specific high-injury matchups
 * 2) Run free estimate ("2 games × 3 markets = 6 credits") and confirm before spending.
 */
export function NbaFetchButton({
  date,
  disabled,
  games,
}: {
  date: string;
  disabled?: boolean;
  games: NbaGamedayGame[];
}) {
  const router = useRouter();
  const [pending, startTransition] = React.useTransition();
  const [showConfig, setShowConfig] = React.useState(false);
  const [markets, setMarkets] = React.useState<string[]>([...NBA_DEFAULT_MARKETS]);
  const [maxGames, setMaxGames] = React.useState<number>(Math.min(NBA_DEFAULT_MAX_GAMES, Math.max(1, games.length)));
  const [selectedGameIds, setSelectedGameIds] = React.useState<string[]>([]);
  const [estimate, setEstimate] = React.useState<NbaFetchEstimate | null>(null);
  const [refetch, setRefetch] = React.useState(false);
  const [phase, setPhase] = React.useState<"idle" | "estimating" | "fetching">("idle");
  const [msg, setMsg] = React.useState<string | null>(null);

  const upcomingGames = games.filter((g) => !g.started);
  const effectiveGameCount =
    selectedGameIds.length > 0 ? selectedGameIds.length : Math.min(maxGames, Math.max(1, upcomingGames.length || games.length));

  function toggleMarket(propType: string) {
    setEstimate(null);
    setMarkets((prev) =>
      prev.includes(propType)
        ? prev.length > 1
          ? prev.filter((m) => m !== propType)
          : prev
        : [...prev, propType],
    );
  }

  function toggleGame(eventId: string) {
    setEstimate(null);
    setSelectedGameIds((prev) =>
      prev.includes(eventId) ? prev.filter((id) => id !== eventId) : [...prev, eventId],
    );
  }

  function runEstimate() {
    setMsg(null);
    setPhase("estimating");
    setRefetch(false);
    startTransition(async () => {
      const e = await estimateNbaFetchAction(date, {
        markets,
        maxGames,
        selectedGameIds: selectedGameIds.length > 0 ? selectedGameIds : undefined,
      });
      setEstimate(e);
      setPhase("idle");
    });
  }

  function confirmFetch() {
    if (!estimate) return;
    setPhase("fetching");
    startTransition(async () => {
      const s = await fetchNbaSlateAction(date, {
        markets: estimate.markets,
        maxGames: estimate.gamesToFetch,
        selectedGameIds: selectedGameIds.length > 0 ? selectedGameIds : undefined,
        allowRefetch: refetch,
      });
      const picks = s.picks ? `${s.picks.created} pick(s) from ${s.picks.evaluated} prop(s)` : "no picks generated";
      setMsg(
        s.skipped
          ? s.reason ?? "Skipped."
          : `Imported ${s.propsImported} NBA prop(s), ${picks}.` +
              (s.error ? ` ${s.error}` : "") +
              (s.reason ? ` ${s.reason}` : "") +
              (s.creditsRemaining != null ? ` ${s.creditsRemaining} credits left.` : ""),
      );
      setEstimate(null);
      setShowConfig(false);
      setPhase("idle");
      router.refresh();
    });
  }

  return (
    <div className="flex flex-col gap-2.5">
      <div className="flex flex-wrap items-center gap-2">
        <Button
          onClick={runEstimate}
          disabled={disabled || pending}
          className="bg-emerald-500 font-semibold text-black hover:bg-emerald-400"
        >
          {phase === "estimating" && pending ? <Loader2 className="h-4 w-4 animate-spin" /> : <Download className="h-4 w-4" />}
          {phase === "estimating" && pending
            ? "Estimating…"
            : selectedGameIds.length > 0
              ? `Fetch ${selectedGameIds.length} selected (${selectedGameIds.length * markets.length} cr)`
              : `Fetch NBA (${effectiveGameCount}g × ${markets.length}m)`}
        </Button>
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() => setShowConfig((v) => !v)}
          disabled={disabled || pending}
        >
          <SlidersHorizontal className="h-3.5 w-3.5" />
          Target games &amp; markets
          {selectedGameIds.length > 0 && (
            <span className="ml-1 rounded-full bg-success/20 px-1.5 py-0.5 font-mono text-[10px] text-success">
              {selectedGameIds.length}
            </span>
          )}
        </Button>
      </div>

      {showConfig && (
        <div className="rounded-xl border border-border-strong bg-background/85 p-3.5 text-xs space-y-3.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="kicker">Credit-Safe NBA Fetch Config (1 credit / market / game)</span>
            <span className="font-mono text-success">
              Est. ≤ {effectiveGameCount * markets.length} credits
            </span>
          </div>

          <div className="space-y-1.5">
            <p className="text-[11px] text-muted-foreground">Markets:</p>
            <div className="flex flex-wrap gap-1.5">
              {NBA_MARKET_OPTIONS.map((opt) => {
                const active = markets.includes(opt.propType);
                return (
                  <button
                    key={opt.propType}
                    type="button"
                    title={opt.note}
                    onClick={() => toggleMarket(opt.propType)}
                    className={cn(
                      "rounded-lg border px-2.5 py-1.5 font-medium transition-colors",
                      active
                        ? "border-success/40 bg-success/10 text-success"
                        : "border-border text-muted-foreground hover:border-border-strong hover:text-foreground",
                    )}
                  >
                    {opt.propType}
                  </button>
                );
              })}
            </div>
          </div>

          {upcomingGames.length > 0 && (
            <div className="space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <p className="text-[11px] text-muted-foreground">
                  Target specific upcoming games (leave all unchecked to use max-games cap):
                </p>
                {selectedGameIds.length > 0 && (
                  <button
                    type="button"
                    onClick={() => {
                      setEstimate(null);
                      setSelectedGameIds([]);
                    }}
                    className="text-[11px] text-primary hover:underline"
                  >
                    Clear selection
                  </button>
                )}
              </div>
              <div className="flex flex-wrap gap-1.5">
                {upcomingGames.map((g) => {
                  const picked = selectedGameIds.includes(g.game.eventId);
                  return (
                    <button
                      key={g.game.eventId}
                      type="button"
                      onClick={() => toggleGame(g.game.eventId)}
                      className={cn(
                        "inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 font-mono text-[11px] transition-colors",
                        picked
                          ? "border-success/50 bg-success/15 text-foreground"
                          : "border-border bg-muted/40 text-muted-foreground hover:border-border-strong hover:text-foreground",
                      )}
                    >
                      <span>
                        {g.game.away.abbr || g.game.away.name} @ {g.game.home.abbr || g.game.home.name}
                      </span>
                      {g.injuries.outCount > 0 && (
                        <span className="rounded bg-danger/15 px-1 text-[10px] text-danger">
                          {g.injuries.outCount} OUT
                        </span>
                      )}
                      {g.injuries.gtdCount > 0 && (
                        <span className="rounded bg-warning/15 px-1 text-[10px] text-warning">
                          {g.injuries.gtdCount} GTD
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {selectedGameIds.length === 0 && (
            <div className="flex flex-wrap items-center gap-3">
              <label className="flex items-center gap-2 text-muted-foreground">
                <span>Max games to buy:</span>
                <input
                  type="number"
                  min={1}
                  max={Math.max(1, Math.min(15, games.length || 15))}
                  value={maxGames}
                  onChange={(e) => {
                    setEstimate(null);
                    setMaxGames(Math.max(1, Math.min(15, Number(e.target.value) || 1)));
                  }}
                  className="h-8 w-16 rounded-md border border-elevated-border bg-input px-2 text-right font-mono text-foreground tabular-nums"
                />
                <span className="text-faint">(of {games.length} on slate)</span>
              </label>
            </div>
          )}
        </div>
      )}

      {estimate && (
        <div className="rounded-xl border border-border-strong bg-background/90 p-3.5 text-sm">
          <div className="flex items-start justify-between gap-3">
            <div className="space-y-1">
              <p className="font-medium">
                {estimate.gamesToFetch} game{estimate.gamesToFetch === 1 ? "" : "s"} × {estimate.markets.length} market
                {estimate.markets.length === 1 ? "" : "s"} ={" "}
                <span className="font-mono font-bold text-success">{estimate.credits} credits</span>
              </p>
              <p className="text-xs text-muted-foreground">
                {estimate.gamesOnSlate} NBA game(s) on ESPN, {estimate.gamesPriced} upcoming on The Odds API
                {estimate.gamesPriced > estimate.gamesToFetch ? ` (capped at ${estimate.gamesToFetch} to save credits)` : ""}.
                Includes 8 sportsbooks + Underdog &amp; PrizePicks at 1 region cost.
                {estimate.creditsKnownRemaining != null
                  ? ` ${estimate.creditsKnownRemaining} left → ≈${estimate.creditsAfter} after (floor ${estimate.floor}).`
                  : ""}
              </p>
              <p className="text-xs text-muted-foreground">Markets: {estimate.markets.join(", ")}</p>
              {estimate.reason && <p className="text-xs text-warning">{estimate.reason}</p>}
            </div>
            <button onClick={() => setEstimate(null)} className="text-muted-foreground hover:text-foreground" aria-label="Dismiss">
              <X className="h-4 w-4" />
            </button>
          </div>
          <div className="mt-3 flex flex-wrap items-center gap-3">
            {estimate.refetchBlocked && (
              <label className="flex items-center gap-2 text-xs text-warning">
                <input
                  type="checkbox"
                  checked={refetch}
                  onChange={(e) => setRefetch(e.target.checked)}
                  className="h-3.5 w-3.5 accent-[var(--color-warning)]"
                />
                Fetch again — re-buys {estimate.gamesToFetch} game(s) ({estimate.credits} credits)
              </label>
            )}
            <Button
              size="sm"
              onClick={confirmFetch}
              disabled={!(estimate.allowed || (estimate.refetchBlocked && refetch)) || pending}
              className="bg-emerald-500 font-semibold text-black hover:bg-emerald-400"
            >
              {phase === "fetching" && pending ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
              {phase === "fetching" && pending ? "Fetching + ranking…" : `Confirm — spend ${estimate.credits} credits`}
            </Button>
          </div>
        </div>
      )}

      {msg && <p className="max-w-xl text-xs text-muted-foreground">{msg}</p>}
    </div>
  );
}
