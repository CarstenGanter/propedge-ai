import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { StatCard } from "@/components/common";
import { EDGE_SOURCE_LABEL } from "@/lib/prizePicksScanner";
import type { PrizePicksScorecard, ScorecardBucket } from "@/lib/prizePicksScorecard";
import { cn } from "@/lib/utils/cn";

function BucketTable({ title, subtitle, buckets }: { title: string; subtitle: string; buckets: ScorecardBucket[] }) {
  return (
    <Card>
      <CardHeader className="pb-3">
        <CardTitle className="text-sm">{title}</CardTitle>
        <CardDescription className="text-xs">{subtitle}</CardDescription>
      </CardHeader>
      <CardContent>
        {buckets.length === 0 ? (
          <p className="text-xs text-muted-foreground">No scanner edges recorded yet.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs tabular-nums">
              <thead>
                <tr className="border-b border-border text-[11px] text-muted-foreground">
                  <th className="py-1.5 pr-3 font-medium">Slice</th>
                  <th className="px-2 py-1.5 text-right font-medium">W-L-P</th>
                  <th className="px-2 py-1.5 text-right font-medium">Hit %</th>
                  <th className="px-2 py-1.5 text-right font-medium">vs 54.25%</th>
                  <th className="px-2 py-1.5 text-right font-medium">Proj %</th>
                  <th className="pl-2 py-1.5 text-right font-medium">5-Flex ROI</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border/60">
                {buckets.map((b) => {
                  const above = b.edgeOverBar != null && b.edgeOverBar >= 0;
                  return (
                    <tr key={b.label} className="hover:bg-surface-subtle/50">
                      <td className="py-2 pr-3 font-medium text-foreground">
                        {b.label}
                        {b.ungraded > 0 && (
                          <span className="ml-1.5 font-mono text-[10px] text-muted-foreground">
                            (+{b.ungraded} ungraded)
                          </span>
                        )}
                      </td>
                      <td className="px-2 py-2 text-right font-mono text-muted-foreground">
                        {b.hits}-{b.misses}
                        {b.pushes > 0 ? `-${b.pushes}` : ""}
                      </td>
                      <td className="px-2 py-2 text-right font-mono font-semibold text-foreground">
                        {b.hitRate != null ? `${b.hitRate.toFixed(1)}%` : "—"}
                      </td>
                      <td
                        className={cn(
                          "px-2 py-2 text-right font-mono font-semibold",
                          b.edgeOverBar == null
                            ? "text-muted-foreground"
                            : above
                              ? "text-success"
                              : "text-danger",
                        )}
                      >
                        {b.edgeOverBar != null
                          ? `${b.edgeOverBar >= 0 ? "+" : ""}${b.edgeOverBar.toFixed(1)}%`
                          : "—"}
                      </td>
                      <td className="px-2 py-2 text-right font-mono text-muted-foreground">
                        {b.avgProjectedProb != null ? `${b.avgProjectedProb.toFixed(1)}%` : "—"}
                      </td>
                      <td
                        className={cn(
                          "pl-2 py-2 text-right font-mono font-semibold",
                          b.impliedFiveFlexRoi == null
                            ? "text-muted-foreground"
                            : b.impliedFiveFlexRoi >= 0
                              ? "text-success"
                              : "text-danger",
                        )}
                      >
                        {b.impliedFiveFlexRoi != null
                          ? `${b.impliedFiveFlexRoi >= 0 ? "+" : ""}${b.impliedFiveFlexRoi.toFixed(1)}%`
                          : "—"}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </CardContent>
    </Card>
  );
}

export function PrizePicksScorecardPanel({ scorecard }: { scorecard: PrizePicksScorecard }) {
  const o = scorecard.overall;
  const beatingBar = o.edgeOverBar != null && o.edgeOverBar >= 0;

  return (
    <div className="space-y-6">
      <div className="grid grid-cols-2 gap-3 sm:gap-4 lg:grid-cols-4">
        <StatCard
          label="Scanner record"
          value={`${o.hits}-${o.misses}${o.pushes ? `-${o.pushes}` : ""}`}
          sub={`${o.decided} decided · ${o.ungraded} ungraded`}
        />
        <StatCard
          label="Non-push hit rate"
          value={o.hitRate != null ? `${o.hitRate.toFixed(1)}%` : "—"}
          sub={
            o.wilsonLow != null && o.wilsonHigh != null
              ? `95% CI ${o.wilsonLow.toFixed(0)}–${o.wilsonHigh.toFixed(0)}%`
              : "No decided legs yet"
          }
          accent={beatingBar ? "success" : "danger"}
        />
        <StatCard
          label="Edge vs 5-Flex bar"
          value={o.edgeOverBar != null ? `${o.edgeOverBar >= 0 ? "+" : ""}${o.edgeOverBar.toFixed(1)}%` : "—"}
          sub={`Break-even ${scorecard.barPercent.toFixed(2)}% per leg`}
          accent={beatingBar ? "success" : "danger"}
        />
        <StatCard
          label="Implied 5-Flex ROI"
          value={
            o.impliedFiveFlexRoi != null
              ? `${o.impliedFiveFlexRoi >= 0 ? "+" : ""}${o.impliedFiveFlexRoi.toFixed(1)}%`
              : "—"
          }
          sub={
            o.avgProjectedProb != null
              ? `Model projected ${o.avgProjectedProb.toFixed(1)}% avg`
              : undefined
          }
          accent={o.impliedFiveFlexRoi != null && o.impliedFiveFlexRoi >= 0 ? "success" : "danger"}
        />
      </div>

      {o.decided < 40 && (
        <div className="rounded-xl border border-warning/30 bg-warning/10 px-4 py-3 text-xs text-body">
          <strong>Small sample ({o.decided} decided legs):</strong> You need ~50–100 graded Scanner legs before the
          95% confidence interval separates real edge from variance. Every edge is replayed at its original fetch time
          and graded against its exact PrizePicks line (pushes excluded from hit rate).
        </div>
      )}

      <div className="grid gap-4 lg:grid-cols-2">
        <BucketTable
          title="By sport"
          subtitle="Where the PrizePicks fixed-payout edge is actually showing up."
          buckets={scorecard.bySport}
        />
        <BucketTable
          title="By line source"
          subtitle="3-Book Exact (books posted the same line) vs Curve (interpolated half-point/whole-number gap)."
          buckets={scorecard.bySource}
        />
        <BucketTable
          title="By prop type"
          subtitle="Compare volume stats (Rebounds, Assists, Receptions) vs yardage."
          buckets={scorecard.byPropType}
        />
        <BucketTable
          title="Placed real vs passed"
          subtitle="Whether your actual slips are capturing the Scanner's edge."
          buckets={scorecard.byPlacement}
        />
      </div>

      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="text-sm">Recent PrizePicks Scanner edges ({scorecard.recent.length})</CardTitle>
          <CardDescription className="text-xs">
            Replayed at each prop&apos;s fetch timestamp and graded directly against the PrizePicks line.
          </CardDescription>
        </CardHeader>
        <CardContent>
          {scorecard.recent.length === 0 ? (
            <p className="text-xs text-muted-foreground">No historical PrizePicks Scanner edges yet.</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs tabular-nums">
                <thead>
                  <tr className="border-b border-border text-[11px] text-muted-foreground">
                    <th className="py-1.5 pr-2 font-medium">Date</th>
                    <th className="px-2 py-1.5 font-medium">Sport</th>
                    <th className="px-2 py-1.5 font-medium">Player &amp; PrizePicks Line</th>
                    <th className="px-2 py-1.5 text-right font-medium">Books</th>
                    <th className="px-2 py-1.5 text-right font-medium">Proj</th>
                    <th className="px-2 py-1.5 font-medium">Source</th>
                    <th className="px-2 py-1.5 text-right font-medium">Actual</th>
                    <th className="pl-2 py-1.5 text-right font-medium">Result</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border/60">
                  {scorecard.recent.map((r) => (
                    <tr key={r.propId} className="hover:bg-surface-subtle/50">
                      <td className="py-2 pr-2 font-mono text-[11px] text-muted-foreground">{r.date}</td>
                      <td className="px-2 py-2 font-mono text-[11px] font-semibold text-foreground">{r.sport}</td>
                      <td className="px-2 py-2">
                        <span className="font-medium text-foreground">{r.playerName}</span>{" "}
                        <span className="font-mono text-muted-foreground">
                          {r.direction === "OVER" ? "More" : "Less"} {r.prizePicksLine} {r.propType}
                        </span>
                        {r.placedReal && (
                          <Badge variant="outline" className="ml-1.5 px-1.5 py-0 text-[9px]">
                            Bet
                          </Badge>
                        )}
                      </td>
                      <td className="px-2 py-2 text-right font-mono text-muted-foreground">{r.booksLine}</td>
                      <td className="px-2 py-2 text-right font-mono text-success">{(r.prob * 100).toFixed(1)}%</td>
                      <td className="px-2 py-2">
                        <span
                          className={cn(
                            "rounded px-1.5 py-0.5 font-mono text-[10px]",
                            r.source === "EXACT_LINE"
                              ? "bg-success/15 text-success"
                              : "bg-warning/15 text-warning",
                          )}
                        >
                          {EDGE_SOURCE_LABEL[r.source]}
                        </span>
                      </td>
                      <td className="px-2 py-2 text-right font-mono text-foreground">
                        {r.actualResult != null ? r.actualResult : "—"}
                      </td>
                      <td className="pl-2 py-2 text-right">
                        <Badge
                          variant={
                            r.grade === "hit"
                              ? "success"
                              : r.grade === "miss"
                                ? "danger"
                                : r.grade === "push" || r.grade === "void"
                                  ? "warning"
                                  : "outline"
                          }
                          className="font-mono text-[10px] uppercase"
                        >
                          {r.grade}
                        </Badge>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
