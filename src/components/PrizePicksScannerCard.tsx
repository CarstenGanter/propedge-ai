"use client";

import * as React from "react";
import { Plus } from "lucide-react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { PRIZEPICKS_FIVE_FLEX_BAR, PRIZEPICKS_LEG_BAR, valueVerdict } from "@/lib/analysis/pickemMath";
import type { PrizePicksEdge } from "@/lib/prizePicksScanner";
import { cn } from "@/lib/utils/cn";

/**
 * Slate-wide PrizePicks fixed-payout +EV scanner shared by /nfl and /nba.
 * Surfaces reliable (< 6h fresh) PrizePicks edges across ALL stored props on a
 * slate, even when Underdog's line is tighter or absent.
 */
export function PrizePicksScannerCard({
  sportLabel,
  edges,
  totalProps,
  pending,
  addingId,
  onAddToBoard,
}: {
  sportLabel: string;
  edges: PrizePicksEdge[];
  totalProps: number;
  pending: boolean;
  addingId: string | null;
  onAddToBoard: (edge: PrizePicksEdge) => void;
}) {
  const [ppMode, setPpMode] = React.useState<"flex5" | "power5">("flex5");

  if (edges.length === 0) return null;

  const ppBar = ppMode === "flex5" ? PRIZEPICKS_FIVE_FLEX_BAR : PRIZEPICKS_LEG_BAR;
  const visibleEdges = edges.filter((e) =>
    ppMode === "flex5" ? valueVerdict(e.flexValue) === "edge" : valueVerdict(e.value) === "edge",
  );

  return (
    <Card className="border-success/35 bg-success/[0.04]">
      <CardHeader>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <CardTitle className="flex flex-wrap items-center gap-2 text-base">
            <span className="size-2 rounded-full bg-success animate-pulse" aria-hidden="true" />
            <span>
              {sportLabel} PrizePicks +EV Scanner ({visibleEdges.length})
            </span>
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
          Reliable sportsbook consensus lines (&lt; 6h fresh) where PrizePicks&apos; standard fixed payout is
          mispriced — scanned across all {totalProps} stored {sportLabel} props. Verify live in the PrizePicks app
          (standard pick, no Goblin/Demon).
        </CardDescription>
      </CardHeader>
      <CardContent>
        {visibleEdges.length === 0 ? (
          <p className="text-xs text-muted-foreground">
            No props clear 5-Power ({(PRIZEPICKS_LEG_BAR * 100).toFixed(2)}%) by +2%+; switch to{" "}
            <strong>5-Flex (54.3%)</strong> to see {edges.length} flex-playable edge(s).
          </p>
        ) : (
          <div className="grid gap-2.5 sm:grid-cols-2 lg:grid-cols-3 tabular-nums">
            {visibleEdges.map((edge) => {
              const evPct = ((ppMode === "flex5" ? edge.flexValue : edge.value) - 1) * 100;
              const isWholePush = Number.isInteger(edge.prizePicksLine);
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

                  <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border pt-2">
                    <div className="flex flex-wrap items-center gap-1.5 font-mono text-[11px]">
                      <span className="text-success font-semibold">{(edge.prob * 100).toFixed(1)}%</span>
                      <span
                        className={cn(
                          "rounded px-1.5 py-0.5 text-[10px]",
                          edge.source === "EXACT_LINE"
                            ? "bg-success/15 text-success"
                            : "bg-warning/15 text-warning",
                        )}
                      >
                        {edge.source === "EXACT_LINE" ? "3-Book Exact" : "Curve"}
                      </span>
                      {isWholePush && (
                        <span
                          className="rounded bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground"
                          title="Whole-number line: exact tie voids/pushes on PrizePicks"
                        >
                          Push line
                        </span>
                      )}
                    </div>
                    {edge.onBoard ? (
                      <span className="font-mono text-[11px] text-muted-foreground">On board ✓</span>
                    ) : (
                      <Button
                        type="button"
                        size="xs"
                        variant="secondary"
                        disabled={pending}
                        onClick={() => onAddToBoard(edge)}
                      >
                        <Plus className="h-3 w-3" />
                        {addingId === edge.propId ? "Adding…" : "Add PP leg"}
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
  );
}
