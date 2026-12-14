import "server-only";
import { prisma } from "@/lib/db/client";
import {
  buildPrizePicksScorecard,
  type PrizePicksScorecard,
} from "@/lib/prizePicksScorecard";
import {
  pickToRecord,
  serializeBankrollEntry,
  serializeParlay,
  serializePick,
  serializeProp,
  serializeTeamParlay,
  serializeTeamPick,
  type SerializedPick,
  type SerializedTeamPick,
} from "@/lib/dto";
import type { BankrollRecord, PickRecord, TeamRecordInput } from "@/lib/analytics";
import type { LineEdgeInput } from "@/lib/analysis/lineEdge";
import { entryCategory } from "@/lib/ledger";
import { pricedAt } from "@/lib/analysis/marketConsensus";
import { consensusOf, parseSnapshot } from "@/lib/marketSnapshot";
import { playedLine } from "@/lib/settlement";
import type { Direction, SettlementStatus, TeamStatus, WagerStatus } from "@/types";

export interface PropModelInput {
  status: SettlementStatus;
  confidenceScore: number;
  entryProb: number | null;
  closingProb: number | null;
  /** False when the played line sits beyond every line the books posted (extrapolated curve — excluded from CLV). */
  linePriced: boolean;
  sport: string;
  /** Only "distribution" picks carry a confidence that is a real probability. */
  scoringProfile: string;
  modelVersion: string;
}

export interface TeamModelInput {
  status: TeamStatus;
  winProbability: number;
  marketWinProb: number;
  closingWinProb: number | null;
  league: string;
}

const PICK_INCLUDE = { playerProp: true } as const;

export async function getPicksForDate(date: string): Promise<SerializedPick[]> {
  const picks = await prisma.pick.findMany({
    where: { date },
    include: PICK_INCLUDE,
    orderBy: { rank: "asc" },
  });
  return picks.map(serializePick);
}

/** The most recent slate that actually has generated picks. */
export async function getLatestPickDate(): Promise<string | null> {
  const latest = await prisma.pick.findFirst({ orderBy: { date: "desc" }, select: { date: true } });
  return latest?.date ?? null;
}

export async function getPickById(id: string): Promise<SerializedPick | null> {
  const pick = await prisma.pick.findUnique({ where: { id }, include: PICK_INCLUDE });
  return pick ? serializePick(pick) : null;
}

export async function getAllPickRecords(): Promise<PickRecord[]> {
  const picks = await prisma.pick.findMany({ include: PICK_INCLUDE });
  return picks.map(pickToRecord);
}

/** Per-pick inputs for calibration (confidence vs. hit) and CLV (entry vs. closing). */
export async function getPropModelInputs(): Promise<PropModelInput[]> {
  const picks = await prisma.pick.findMany({
    select: {
      status: true,
      confidenceScore: true,
      entryProb: true,
      closingProb: true,
      scoringProfile: true,
      modelVersion: true,
      playerProp: { select: { sport: true, line: true, underdogLine: true, marketDataJson: true } },
    },
  });
  return picks.map((p) => {
    const consensus = consensusOf(parseSnapshot(p.playerProp.marketDataJson));
    const line = playedLine(p.playerProp.line, p.playerProp.underdogLine);
    return {
      status: p.status as SettlementStatus,
      confidenceScore: p.confidenceScore,
      entryProb: p.entryProb,
      closingProb: p.closingProb,
      linePriced: consensus ? pricedAt(consensus, line) : true,
      sport: p.playerProp.sport,
      scoringProfile: p.scoringProfile,
      modelVersion: p.modelVersion,
    };
  });
}

export async function getPendingPicks(): Promise<SerializedPick[]> {
  const picks = await prisma.pick.findMany({
    where: { status: "pending" },
    include: PICK_INCLUDE,
    orderBy: [{ date: "desc" }, { rank: "asc" }],
  });
  return picks.map(serializePick);
}

export async function getProps(where?: { date?: string; sport?: string }) {
  const props = await prisma.playerProp.findMany({
    // Withdrawn props (no longer offered) are kept for research, not listed.
    where: { ...where, status: { not: "withdrawn" } },
    orderBy: [{ date: "desc" }, { createdAt: "desc" }],
  });
  return props.map(serializeProp);
}

export async function getBankrollEntries() {
  const entries = await prisma.bankrollEntry.findMany({ orderBy: { date: "desc" } });
  return entries.map(serializeBankrollEntry);
}

/** Bankroll rows enriched with sport/propType (via the linked pick) for P/L breakdowns. */
/**
 * Every bankroll row with what the real-money ledger needs to file it: whether
 * it was really placed, its legacy status, and its sport and prop type — a
 * single's from its pick, a slip's from its legs (a mixed bucket when they
 * differ), a team bet's from its league. Slips used to carry no sport at all,
 * so a sport-filtered table silently left every slip out.
 */
export async function getBankrollRecords(): Promise<BankrollRecord[]> {
  const entries = await prisma.bankrollEntry.findMany({
    include: { pick: { include: { playerProp: true } } },
  });
  const ids = (k: "parlayId" | "teamParlayId" | "teamPickId") =>
    [...new Set(entries.map((e) => e[k]).filter((x): x is string => x != null))];
  const [parlays, teamParlays, teamPicks] = await Promise.all([
    prisma.parlay.findMany({
      where: { id: { in: ids("parlayId") } },
      select: {
        id: true,
        legs: { select: { submittedPropType: true, pick: { select: { playerProp: { select: { sport: true, propType: true } } } } } },
      },
    }),
    prisma.teamParlay.findMany({
      where: { id: { in: ids("teamParlayId") } },
      select: { id: true, legs: { select: { teamPick: { select: { league: true } } } } },
    }),
    prisma.teamPick.findMany({ where: { id: { in: ids("teamPickId") } }, select: { id: true, league: true } }),
  ]);
  // A frozen leg files under the prop type it was submitted as.
  const slipCategory = new Map(
    parlays.map((p) => [
      p.id,
      entryCategory(p.legs.map((l) => ({ sport: l.pick.playerProp.sport, propType: l.submittedPropType ?? l.pick.playerProp.propType }))),
    ]),
  );
  const teamParlayCategory = new Map(
    teamParlays.map((t) => [t.id, entryCategory(t.legs.map((l) => ({ sport: l.teamPick.league, propType: "Moneyline" })))]),
  );
  const teamPickLeague = new Map(teamPicks.map((t) => [t.id, t.league]));

  return entries.map((e) => {
    const category = e.pick
      ? { sport: e.pick.playerProp.sport, propType: e.pick.playerProp.propType }
      : e.parlayId
        ? slipCategory.get(e.parlayId) ?? {}
        : e.teamParlayId
          ? teamParlayCategory.get(e.teamParlayId) ?? {}
          : e.teamPickId && teamPickLeague.has(e.teamPickId)
            ? { sport: teamPickLeague.get(e.teamPickId), propType: "Moneyline" }
            : {};
    return {
      date: e.date,
      profitLoss: e.profitLoss,
      stake: e.stake,
      payout: e.payout,
      status: e.status as WagerStatus,
      entryType: e.entryType,
      sport: category.sport,
      propType: category.propType,
      placedReal: e.placedReal,
      isDemo: e.isDemo,
      ledgerStatus: e.ledgerStatus,
    };
  });
}

export async function getParlays() {
  const parlays = await prisma.parlay.findMany({
    include: { legs: { include: { pick: { include: { playerProp: true } } } } },
    orderBy: { date: "desc" },
  });
  return parlays.map(serializeParlay);
}

/** Settled + pending picks for a date, for the Results page. */
export async function getResultsForDate(date: string) {
  const picks = await prisma.pick.findMany({
    where: { date },
    include: PICK_INCLUDE,
    orderBy: [{ status: "asc" }, { rank: "asc" }],
  });
  return picks.map(serializePick);
}

export async function getDistinctPickDates(): Promise<string[]> {
  const rows = await prisma.pick.findMany({
    distinct: ["date"],
    select: { date: true },
    orderBy: { date: "desc" },
  });
  return rows.map((r) => r.date);
}

/**
 * Picks where a pick'em line was actually recorded, for testing whether line
 * shopping produces an edge. Demo rows are excluded so synthetic data can never
 * make the answer look better than it is.
 */
export async function getLineEdgeInputs(sport?: string): Promise<LineEdgeInput[]> {
  const picks = await prisma.pick.findMany({
    where: {
      isDemo: false,
      playerProp: { underdogLine: { not: null }, ...(sport ? { sport } : {}) },
    },
    include: PICK_INCLUDE,
  });
  const out: LineEdgeInput[] = [];
  for (const p of picks) {
    const pp = p.playerProp;
    if (pp.underdogLine == null) continue;
    const market = parseMarketLine(pp.marketDataJson) ?? pp.line;
    out.push({
      underdogLine: pp.underdogLine,
      marketLine: market,
      direction: pp.direction as Direction,
      status: p.status as SettlementStatus,
      propType: pp.propType,
    });
  }
  return out;
}

function parseMarketLine(json: string | null): number | null {
  if (!json) return null;
  try {
    const m = JSON.parse(json) as { marketLine?: number };
    return typeof m.marketLine === "number" ? m.marketLine : null;
  } catch {
    return null;
  }
}

export async function getAvoidList() {
  return prisma.avoidListItem.findMany({ orderBy: { createdAt: "desc" } });
}

// ---- Team picks ----

export async function getTeamPicksForDate(date: string): Promise<SerializedTeamPick[]> {
  const picks = await prisma.teamPick.findMany({ where: { date }, orderBy: { rank: "asc" } });
  return picks.map(serializeTeamPick);
}

export async function getTeamPickById(id: string): Promise<SerializedTeamPick | null> {
  const pick = await prisma.teamPick.findUnique({ where: { id } });
  return pick ? serializeTeamPick(pick) : null;
}

export async function getLatestTeamPickDate(): Promise<string | null> {
  const latest = await prisma.teamPick.findFirst({ orderBy: { date: "desc" }, select: { date: true } });
  return latest?.date ?? null;
}

export async function getAllTeamRecords(): Promise<TeamRecordInput[]> {
  const picks = await prisma.teamPick.findMany({ select: { league: true, status: true } });
  return picks.map((p) => ({ league: p.league, status: p.status as TeamStatus }));
}

/** Per-team-pick inputs for calibration (win prob vs. win) and CLV. */
export async function getTeamModelInputs(): Promise<TeamModelInput[]> {
  const picks = await prisma.teamPick.findMany({
    select: { status: true, winProbability: true, marketWinProb: true, closingWinProb: true, league: true },
  });
  return picks.map((p) => ({
    status: p.status as TeamStatus,
    winProbability: p.winProbability,
    marketWinProb: p.marketWinProb,
    closingWinProb: p.closingWinProb,
    league: p.league,
  }));
}

export async function getDistinctTeamPickDates(): Promise<string[]> {
  const rows = await prisma.teamPick.findMany({
    distinct: ["date"],
    select: { date: true },
    orderBy: { date: "desc" },
  });
  return rows.map((r) => r.date);
}

/**
 * Pending picks for the parlay builder: the 60 newest, plus every pending pick
 * on `includeDate` (so a deep-linked slate is always fully present).
 */
export async function getPicksForParlayBuilder(opts?: { includeDate?: string }): Promise<SerializedPick[]> {
  const picks = await prisma.pick.findMany({
    where: { status: "pending" },
    include: PICK_INCLUDE,
    orderBy: [{ date: "desc" }, { confidenceScore: "desc" }],
    take: 60,
  });
  if (opts?.includeDate) {
    const seen = new Set(picks.map((p) => p.id));
    const extra = await prisma.pick.findMany({
      where: { status: "pending", date: opts.includeDate },
      include: PICK_INCLUDE,
      orderBy: { confidenceScore: "desc" },
    });
    for (const p of extra) if (!seen.has(p.id)) picks.push(p);
  }
  return picks.map(serializePick);
}

// ---- Team parlays (moneyline) ----

export async function getTeamParlays() {
  const parlays = await prisma.teamParlay.findMany({
    include: { legs: { include: { teamPick: true } } },
    orderBy: { date: "desc" },
  });
  return parlays.map(serializeTeamParlay);
}

/** Pending team picks for the moneyline parlay builder (highest confidence first). */
export async function getTeamPicksForParlayBuilder(): Promise<SerializedTeamPick[]> {
  const picks = await prisma.teamPick.findMany({
    where: { status: "pending" },
    orderBy: [{ date: "desc" }, { confidenceScore: "desc" }],
    take: 60,
  });
  return picks.map(serializeTeamPick);
}

/**
 * Historical PrizePicks +EV Scanner scorecard across all stored non-demo props
 * that carried a PrizePicks venue quote (replayed at fetch time, zero lookahead).
 */
export async function getPrizePicksScannerScorecard(sport?: string): Promise<PrizePicksScorecard> {
  const rows = await prisma.playerProp.findMany({
    where: {
      isDemo: false,
      ...(sport && sport !== "All" ? { sport } : {}),
      marketDataJson: { contains: '"prizepicks"' },
    },
    select: {
      id: true,
      date: true,
      sport: true,
      playerName: true,
      team: true,
      opponent: true,
      propType: true,
      line: true,
      status: true,
      actualResult: true,
      marketDataJson: true,
      picks: { select: { placedReal: true } },
    },
  });

  return buildPrizePicksScorecard(
    rows.map((r) => ({
      id: r.id,
      date: r.date,
      sport: r.sport,
      playerName: r.playerName,
      team: r.team,
      opponent: r.opponent,
      propType: r.propType,
      line: r.line,
      status: r.status,
      actualResult: r.actualResult,
      marketDataJson: r.marketDataJson,
      placedReal: r.picks.some((p) => p.placedReal),
    })),
  );
}
