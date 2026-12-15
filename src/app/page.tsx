import Link from "next/link";
import {
  Activity,
  ArrowRight,
  Calculator,
  DollarSign,
  Percent,
  ShieldCheck,
  Target,
  TrendingUp,
  Wallet,
  Zap,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { StatCard, EmptyState, SectionHeading } from "@/components/common";
import { PickCard } from "@/components/PickCard";
import { DemoDataBadge } from "@/components/badges";
import { CrossSportFlexBuilderCard } from "@/components/CrossSportFlexBuilderCard";
import { NbaLineupShockCard } from "@/components/nba/NbaLineupShockCard";
import { getTodayCrossSportFlexPool } from "@/lib/prizePicksToday";
import { getNbaLineupShocks } from "@/lib/nba/lineupShockData";
import { hasKey } from "@/lib/providers/config";
import {
  getAllPickRecords,
  getAllTeamRecords,
  getBankrollRecords,
  getLatestPickDate,
  getPicksForDate,
  getPendingPicks,
} from "@/lib/queries";
import { getSettings } from "@/lib/settings";
import { computeRecord, computeTeamRecord, summarizeBankroll } from "@/lib/analytics";
import { canonicalLedger } from "@/lib/ledger";
import { formatCurrency, formatPercent, formatSignedCurrency } from "@/lib/utils/format";
import { formatSlate, isoWeekKey, monthKey, todaySlate } from "@/lib/utils/dates";

export const dynamic = "force-dynamic";

export default async function DashboardPage() {
  const [settings, records, bankroll, latestDate, pending, teamRecords, flexPool, nbaShocks] = await Promise.all([
    getSettings(),
    getAllPickRecords(),
    getBankrollRecords(),
    getLatestPickDate(),
    getPendingPicks(),
    getAllTeamRecords(),
    getTodayCrossSportFlexPool(),
    getNbaLineupShocks().catch(() => []),
  ]);

  const record = computeRecord(records);
  const teamRecord = computeTeamRecord(teamRecords);
  // Real money only: the same canonical ledger as Analytics, so a simulated
  // slip or an unresolved legacy row never moves the bankroll.
  const ledger = canonicalLedger(bankroll, "All").entries;
  const summary = summarizeBankroll(ledger, settings.bankrollStartingAmount);
  const today = todaySlate();
  const settledEntries = ledger.filter((b) => b.status !== "pending");
  const sumPL = (rows: typeof settledEntries) => rows.reduce((s, b) => s + b.profitLoss, 0);
  const dailyPL = sumPL(settledEntries.filter((b) => b.date === today));
  const weekPL = sumPL(settledEntries.filter((b) => isoWeekKey(b.date) === isoWeekKey(today)));
  const monthPL = sumPL(settledEntries.filter((b) => monthKey(b.date) === monthKey(today)));

  const displayDate = latestDate ?? today;
  const topPicks = latestDate ? (await getPicksForDate(latestDate)).slice(0, 5) : [];

  return (
    <div className="space-y-8">
      {/* Template 1 Hero Command Surface — Personal Research Desk (no paywalls) */}
      <section className="grid-bg relative overflow-hidden rounded-2xl border border-border-strong bg-card p-6 shadow-2xl shadow-black/40 sm:p-8 lg:p-10">
        <div className="hero-glow pointer-events-none absolute inset-0" aria-hidden="true" />
        <div className="relative flex flex-col gap-6 lg:flex-row lg:items-end lg:justify-between">
          <div className="max-w-2xl">
            <div className="mb-4 inline-flex flex-wrap items-center gap-2 rounded-full border border-border-strong bg-background/70 px-3 py-1 text-xs text-body">
              <span className="size-2 rounded-full bg-success animate-pulse" aria-hidden="true" />
              <span className="font-mono text-[11px]">v2.0 MARKET-FIRST · 8-BOOK EXACT-LINE CONSENSUS</span>
              {settings.demoMode && <DemoDataBadge />}
            </div>

            <h1 className="text-3xl font-bold leading-[1.1] tracking-tight text-foreground sm:text-5xl">
              Find verified pick&apos;em{" "}
              <span className="gradient-text">market mispricings.</span>
            </h1>

            <p className="mt-4 max-w-xl text-sm leading-relaxed text-muted-foreground sm:text-base">
              De-vigs 8 sportsbooks at the exact line, flags soft PrizePicks &amp; Underdog numbers,
              and passes whenever the edge isn&apos;t real. Every slip is graded honestly by CLV and
              real-money P/L.
            </p>

            <div className="mt-6 flex flex-wrap items-center gap-3">
              <Button
                asChild
                size="lg"
                className="bg-emerald-500 font-semibold text-black shadow-lg shadow-emerald-500/20 hover:bg-emerald-400"
              >
                <Link href="/nba">
                  <Zap className="h-4 w-4" /> NBA Pick&apos;em Board
                </Link>
              </Button>
              <Button asChild variant="secondary" size="lg">
                <Link href="/nfl">
                  <Target className="h-4 w-4" /> NFL Gameday
                </Link>
              </Button>
              <Button asChild variant="outline" size="lg">
                <Link href="/calculator">
                  <Calculator className="h-4 w-4" /> EV Calculator
                </Link>
              </Button>
              <Button asChild variant="ghost" size="lg">
                <Link href="/analytics">
                  <ShieldCheck className="h-4 w-4" /> CLV Audit
                </Link>
              </Button>
            </div>
          </div>

          {/* Live Desk Pulse Card */}
          <div className="grid shrink-0 grid-cols-2 gap-3 rounded-xl border border-border bg-background/80 p-4 backdrop-blur-md sm:min-w-[280px]">
            <div>
              <p className="kicker">Pending picks</p>
              <p className="mt-1 font-mono text-2xl font-bold tabular-nums text-foreground">{pending.length}</p>
            </div>
            <div>
              <p className="kicker">Real ROI</p>
              <p
                className={
                  summary.roi >= 0
                    ? "mt-1 font-mono text-2xl font-bold tabular-nums text-success"
                    : "mt-1 font-mono text-2xl font-bold tabular-nums text-danger"
                }
              >
                {formatPercent(summary.roi)}
              </p>
            </div>
            <div className="col-span-2 border-t border-border pt-2.5 text-xs text-muted-foreground">
              Latest slate: <span className="font-mono text-foreground">{formatSlate(displayDate)}</span>
            </div>
          </div>
        </div>
      </section>

      {/* Primary KPI Strip */}
      <div className="grid grid-cols-2 gap-3 sm:gap-4 lg:grid-cols-4">
        <StatCard
          label="Real bankroll"
          value={formatCurrency(summary.currentBankroll)}
          sub={`Start ${formatCurrency(summary.startingAmount)}`}
          accent={summary.currentBankroll >= summary.startingAmount ? "success" : "danger"}
          icon={<Wallet className="h-5 w-5" />}
        />
        <StatCard
          label="All-time P/L"
          value={formatSignedCurrency(summary.profitLoss)}
          sub={`ROI ${formatPercent(summary.roi)} · ${summary.wins}W-${summary.losses}L`}
          accent={summary.profitLoss >= 0 ? "success" : "danger"}
          icon={<DollarSign className="h-5 w-5" />}
        />
        <StatCard
          label="Today's P/L"
          value={formatSignedCurrency(dailyPL)}
          sub={formatSlate(today)}
          accent={dailyPL >= 0 ? "success" : "danger"}
          icon={<TrendingUp className="h-5 w-5" />}
        />
        <StatCard
          label="Board hit rate"
          value={formatPercent(record.hitRate)}
          sub={`${record.hits}-${record.misses}${record.pushes ? `-${record.pushes}` : ""} settled`}
          accent="primary"
          icon={<Percent className="h-5 w-5" />}
        />
      </div>

      {/* NBA Star-Out Lineup Shock Alert (auto-hides when quiet) */}
      <NbaLineupShockCard alerts={nbaShocks} oddsConfigured={hasKey("ODDS_API_KEY")} compact />

      {/* Cross-Sport PrizePicks 5-Flex Slip Builder (NFL + NBA pooled) */}
      <CrossSportFlexBuilderCard
        today={flexPool.today}
        candidates={flexPool.selection.candidates}
        initialSelectedIds={flexPool.selection.selected.map((e) => e.propId)}
        totalScannedProps={flexPool.totalScannedProps}
        scannedPropsBySport={flexPool.scannedPropsBySport}
        currentBankroll={summary.currentBankroll}
        defaultStake={settings.defaultStake}
      />

      {/* Discipline & Operating Guardrails Strip (Template 1 Proof Grid) */}
      <section aria-label="Operating rules" className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <RuleCard
          kicker="Exact-Line Gate"
          headline="3+ Book Groups"
          copy="Only lines posted and agreed on by 3+ independent groups within 6 hours qualify as Playable."
        />
        <RuleCard
          kicker="Pick'em Cushion"
          headline="+2.0% Min EV"
          copy="Books' no-vig probability × payout must clear 1.02. Passing is the default on thin slates."
          accent="success"
        />
        <RuleCard
          kicker="Vacated Carries"
          headline="82% RB Shift"
          copy="Out-of-sample nflverse redistribution flags backup RBs immediately when a starter is ruled Out."
          accent="warning"
        />
        <RuleCard
          kicker="Push & Kelly Math"
          headline="¼-Kelly Sizing"
          copy="Whole-number ties stay separate from wins/losses, and stakes only unlock on all-exact-line slips."
          accent="primary"
        />
      </section>

      <div className="grid gap-6 lg:grid-cols-3">
        <div className="min-w-0 space-y-4 lg:col-span-2">
          <SectionHeading
            title="Top picks"
            description={topPicks.length ? formatSlate(displayDate) : "Latest slate"}
            action={
              <Button asChild variant="ghost" size="sm">
                <Link href="/picks">
                  View all <ArrowRight className="h-3.5 w-3.5" />
                </Link>
              </Button>
            }
          />
          {topPicks.length === 0 ? (
            <EmptyState
              icon={<Target className="h-8 w-8" />}
              title="No picks yet"
              description="Open NFL Gameday to fetch today's slate, or generate picks from Research Lab."
              action={
                <Button asChild>
                  <Link href="/nfl">Go to NFL Gameday</Link>
                </Button>
              }
            />
          ) : (
            <div className="space-y-3">
              {topPicks.map((p, i) => (
                <PickCard key={p.id} pick={p} defaultOpen={i === 0} />
              ))}
            </div>
          )}
        </div>

        <div className="space-y-4">
          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-2">
                <Activity className="h-4 w-4 text-success" /> Desk snapshot
              </CardTitle>
            </CardHeader>
            <CardContent className="space-y-3 text-sm">
              <Row label="Total picks" value={record.total} />
              <Row label="Settled" value={record.settled} />
              <Row label="Pending" value={pending.length} />
              <Row label="Pushes / voids" value={record.pushes + record.voids} />
              <Row label="Wagers won" value={summary.wins} />
              <Row label="Wagers lost" value={summary.losses} />
              <Row label="Amount staked" value={formatCurrency(summary.staked)} />
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>Profit / loss by period</CardTitle>
            </CardHeader>
            <CardContent className="space-y-3 text-sm">
              <PLRow label="Today" value={dailyPL} />
              <PLRow label="This week" value={weekPL} />
              <PLRow label="This month" value={monthPL} />
              <PLRow label="All-time" value={summary.profitLoss} />
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>Quick workflow</CardTitle>
            </CardHeader>
            <CardContent className="grid gap-2">
              <Button asChild variant="secondary"><Link href="/nba">NBA Pick&apos;em board</Link></Button>
              <Button asChild variant="secondary"><Link href="/nfl">NFL Gameday board</Link></Button>
              <Button asChild variant="secondary"><Link href="/calculator">Pick&apos;em EV &amp; de-vig tool</Link></Button>
              <Button asChild variant="secondary"><Link href="/parlays">Build / review slips</Link></Button>
              <Button asChild variant="secondary"><Link href="/results">Settle results</Link></Button>
              <Button asChild variant="secondary"><Link href="/analytics">CLV &amp; model quality</Link></Button>
            </CardContent>
          </Card>

          {teamRecord.total > 0 && (
            <Card>
              <CardHeader>
                <CardTitle className="flex items-center gap-2">
                  <Target className="h-4 w-4 text-primary" /> Team picks
                </CardTitle>
              </CardHeader>
              <CardContent className="space-y-3 text-sm">
                <Row label="Record" value={`${teamRecord.wins}-${teamRecord.losses}${teamRecord.pushes ? `-${teamRecord.pushes}` : ""}`} />
                <Row label="Win rate" value={formatPercent(teamRecord.winRate)} />
                <Row label="Pending" value={teamRecord.pending} />
                <Button asChild variant="ghost" size="sm" className="w-full"><Link href="/teams">Go to Team Picks →</Link></Button>
              </CardContent>
            </Card>
          )}
        </div>
      </div>
    </div>
  );
}

function RuleCard({
  kicker,
  headline,
  copy,
  accent = "default",
}: {
  kicker: string;
  headline: string;
  copy: string;
  accent?: "default" | "success" | "warning" | "primary";
}) {
  const color = {
    default: "text-foreground",
    success: "text-success",
    warning: "text-warning",
    primary: "text-primary",
  }[accent];
  return (
    <div className="glass rounded-xl p-4">
      <div className="kicker">{kicker}</div>
      <div className={`mt-1.5 font-mono text-xl font-bold tracking-tight ${color}`}>{headline}</div>
      <p className="mt-1.5 text-xs leading-relaxed text-muted-foreground">{copy}</p>
    </div>
  );
}

function Row({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div className="flex items-center justify-between">
      <span className="text-muted-foreground">{label}</span>
      <span className="font-mono font-medium tabular-nums">{value}</span>
    </div>
  );
}

function PLRow({ label, value }: { label: string; value: number }) {
  return (
    <div className="flex items-center justify-between">
      <span className="text-muted-foreground">{label}</span>
      <span className={value >= 0 ? "font-mono font-medium tabular-nums text-success" : "font-mono font-medium tabular-nums text-danger"}>
        {formatSignedCurrency(value)}
      </span>
    </div>
  );
}
