import type {
  BankrollEntry,
  Evidence,
  Parlay,
  ParlayLeg,
  Pick,
  PlayerProp,
  TeamParlay,
  TeamParlayLeg,
  TeamPick,
} from "@prisma/client";
import type {
  Direction,
  EvidenceItem,
  RiskLevel,
  ScoreBreakdown,
  SettlementStatus,
  TeamScoreBreakdown,
  TeamSide,
  TeamStatus,
} from "@/types";
import type { PickRecord } from "@/lib/analytics";
import { consensusOf, parseSnapshot, type LineSource } from "@/lib/marketSnapshot";
import { readAtLine, type LineReadSource } from "@/lib/analysis/marketConsensus";
import { isClippedPick } from "@/lib/analysis/probabilityModel";
import { bestPrizePicksSide, prizePicksFlexValue, prizePicksValue, readVenueLine, type LineFlag } from "@/lib/analysis/venues";
import { marketFeatures, type MarketFeatures } from "@/lib/analysis/marketFeatures";
import { legDisplay } from "@/lib/legContract";

export interface SerializedProp {
  id: string;
  date: string;
  sport: string;
  league: string;
  playerName: string;
  team: string;
  opponent: string;
  /** The player's own team id; `team` is the home side and cannot identify team-mates. */
  playerTeamId: string | null;
  gameStartTime: string | null;
  propType: string;
  line: number;
  underdogLine: number | null;
  /** Does the pick'em platform post this prop? null = never checked. */
  underdogAvailable: boolean | null;
  /** Underdog's per-pick payout tag; null = standard or not entered. */
  underdogPickMultiplier: number | null;
  marketLine: number | null;
  marketProjection: number | null;
  /** Where the Underdog line came from — the feed, or typed by the user. */
  underdogLineSource: LineSource | null;
  /** At least three independent books behind the market; null for older props. */
  marketReliable: boolean | null;
  /** The Underdog line read against the books' consensus, when both exist. */
  /** `priced` is false when Underdog's line is beyond what the books posted — the probability is extrapolated. */
  /** EXACT_LINE: the books posted the line played; CURVE: translated from lines they did post. Null without a consensus. */
  marketSource: "EXACT_LINE" | "CURVE" | null;
  /** probAtLine is P(win | graded); pPush is the chance of a tie (a void) at a whole-number line. */
  underdogRead: { flag: LineFlag; lineGap: number; probAtLine: number; priced: boolean; pPush: number } | null;
  /** PrizePicks' line and the side the books favour at it (its multiplier is the same either way). */
  prizePicks: {
    line: number;
    direction: Direction;
    prob: number;
    value: number;
    flexValue: number;
    source: LineReadSource;
    priced: boolean;
    gapSigma: number | null;
  } | null;
  /** Venue gap, book-group dispersion and quote age, from the stored quotes. Features only. */
  marketFeatures: MarketFeatures | null;
  direction: Direction;
  source: string;
  projection: number | null;
  payoutMultiplier: number | null;
  injuryStatus: string | null;
  notes: string | null;
  status: SettlementStatus;
  actualResult: number | null;
  isDemo: boolean;
}

export interface SerializedPick {
  id: string;
  playerPropId: string;
  date: string;
  confidenceScore: number;
  edgeScore: number;
  riskLevel: RiskLevel;
  rank: number;
  recommendedStake: number;
  reasoningSummary: string;
  deepDiveAnalysis: string;
  verdict: string;
  scoreBreakdown: ScoreBreakdown;
  evidence: EvidenceItem[];
  warnings: string[];
  reasonsFor: string[];
  reasonsAgainst: string[];
  tags: string[];
  userNote: string | null;
  modelVersion: string;
  status: SettlementStatus;
  actualResult: number | null;
  placedReal: boolean;
  isDemo: boolean;
  /** True once a closing line was recorded for this pick (drives CLV). */
  closingCaptured: boolean;
  /** Engine that scored this pick; only "distribution" makes confidence a probability. */
  scoringProfile: string;
  /**
   * Books' no-vig probability of this side at the line being played. Falls back
   * to the probability at the books' own line only when the two lines agree.
   */
  marketProb: number | null;
  /** The probability model's P(this side) before the clip; null before 2026-11-30 or off the probability model. */
  rawProb: number | null;
  /** The confidence sits on the 0.33–0.70 clip: no EV is computed on it. */
  probClipped: boolean;
  /** Value of the entered Underdog line vs the sharp-market fair value (>0 = soft). */
  underdogEdge: number | null;
  prop: SerializedProp;
}

/**
 * How much softer the pick'em line is than the sharp market line, in stat units
 * (positive = favorable). This must compare LINE to LINE.
 *
 * It previously measured against `marketProjection`, which is not a projection
 * at all: the Odds API adapter synthesises it by nudging the line in proportion
 * to the market's lean *and to the line's magnitude*. That made the edge nonzero
 * even when Underdog posted the identical number, and made it grow with line
 * size, so a worthless "+1.5" on a receiving-yards prop outranked a genuinely
 * valuable "+0.5" on receptions.
 */
export function computeUnderdogEdge(p: SerializedProp): number | null {
  if (p.underdogLine == null) return null;
  const reference = p.marketLine ?? p.line;
  const sign = p.direction === "OVER" ? 1 : -1;
  // `+ 0` normalises -0 (which renders as "-0" and breaks equality checks).
  return Math.round(sign * (reference - p.underdogLine) * 10) / 10 + 0;
}

function safeParse<T>(json: string, fallback: T): T {
  try {
    return JSON.parse(json) as T;
  } catch {
    return fallback;
  }
}

function parseMarket(json: string | null): { marketLine: number | null; projection: number | null } {
  if (!json) return { marketLine: null, projection: null };
  try {
    const m = JSON.parse(json) as { marketLine?: number; projection?: number };
    return { marketLine: m.marketLine ?? null, projection: m.projection ?? null };
  } catch {
    return { marketLine: null, projection: null };
  }
}

export function serializeProp(p: PlayerProp): SerializedProp {
  const market = parseMarket(p.marketDataJson);
  const snap = parseSnapshot(p.marketDataJson);
  // A pending prop is judged as of now (or kickoff, if that has passed): quotes
  // older than MAX_QUOTE_AGE_MS no longer price it. Settled props keep the read
  // they were judged on.
  const consensus = consensusOf(
    snap,
    p.status === "pending" ? { asOf: Math.min(Date.now(), p.gameStartTime?.getTime() ?? Date.now()) } : {},
  );
  const ud = consensus && p.underdogLine != null ? readVenueLine(consensus, p.underdogLine, p.direction as Direction) : null;
  const ppLine = snap?.venues?.prizepicks;
  const pp = consensus && ppLine != null ? bestPrizePicksSide(consensus, ppLine) : null;
  return {
    underdogLineSource: snap?.underdogLineSource ?? (p.underdogLine != null ? "manual" : null),
    marketSource: ud ? ud.source : consensus ? readAtLine(consensus, p.line).source : null,
    // At the line actually played, on that line's own evidence.
    marketReliable: ud ? ud.reliable : consensus ? readAtLine(consensus, p.line).reliable : null,
    underdogRead: ud ? { flag: ud.flag, lineGap: ud.lineGap, probAtLine: ud.probAtVenue, priced: ud.priced, pPush: ud.pPush } : null,
    prizePicks: pp && ppLine != null && consensus
      ? {
          line: ppLine,
          direction: pp.dir,
          prob: pp.read.probAtVenue,
          value: prizePicksValue(pp.read),
          flexValue: prizePicksFlexValue(pp.read),
          source: pp.read.source,
          priced: pp.read.priced,
          gapSigma: consensus.sigma > 0 ? (pp.dir === "OVER" ? consensus.referenceLine - ppLine : ppLine - consensus.referenceLine) / consensus.sigma : null,
        }
      : null,
    marketFeatures:
      snap?.quotes?.length && snap.consensus
        ? marketFeatures({
            propType: snap.consensus.propType,
            quotes: snap.quotes.map((q) => ({ book: q.book, line: q.line, over: q.over, under: q.under, lastUpdate: q.lastUpdate })),
            venueLine: p.underdogLine,
            direction: p.direction as Direction,
            fetchedAt: snap.fetchedAt ? new Date(snap.fetchedAt) : null,
          })
        : null,
    id: p.id,
    date: p.date,
    sport: p.sport,
    league: p.league,
    playerName: p.playerName,
    team: p.team,
    opponent: p.opponent,
    playerTeamId: p.playerTeamId,
    gameStartTime: p.gameStartTime ? p.gameStartTime.toISOString() : null,
    propType: p.propType,
    line: p.line,
    underdogLine: p.underdogLine,
    underdogAvailable: p.underdogAvailable ?? null,
    underdogPickMultiplier: p.underdogPickMultiplier ?? null,
    marketLine: market.marketLine,
    marketProjection: market.projection,
    direction: p.direction as Direction,
    source: p.source,
    projection: p.projection,
    payoutMultiplier: p.payoutMultiplier,
    injuryStatus: p.injuryStatus,
    notes: p.notes,
    status: p.status as SettlementStatus,
    actualResult: p.actualResult,
    isDemo: p.isDemo,
  };
}

export function serializePick(
  pick: Pick & { playerProp: PlayerProp },
): SerializedPick {
  const prop = serializeProp(pick.playerProp);
  return {
    id: pick.id,
    playerPropId: pick.playerPropId,
    date: pick.date,
    confidenceScore: pick.confidenceScore,
    edgeScore: pick.edgeScore,
    riskLevel: pick.riskLevel as RiskLevel,
    rank: pick.rank,
    recommendedStake: pick.recommendedStake,
    reasoningSummary: pick.reasoningSummary,
    deepDiveAnalysis: pick.deepDiveAnalysis,
    verdict: pick.verdict,
    scoreBreakdown: safeParse<ScoreBreakdown>(pick.scoreBreakdownJson, {} as ScoreBreakdown),
    evidence: safeParse<EvidenceItem[]>(pick.evidenceJson, []),
    warnings: safeParse<string[]>(pick.warningsJson, []),
    reasonsFor: safeParse<string[]>(pick.reasonsForJson, []),
    reasonsAgainst: safeParse<string[]>(pick.reasonsAgainstJson, []),
    tags: safeParse<string[]>(pick.tagsJson, []),
    userNote: pick.userNote,
    modelVersion: pick.modelVersion,
    status: pick.status as SettlementStatus,
    actualResult: pick.actualResult,
    placedReal: pick.placedReal,
    isDemo: pick.isDemo,
    closingCaptured: pick.closingProb != null,
    scoringProfile: pick.scoringProfile,
    marketProb:
      pick.marketProb ??
      (pick.playerProp.underdogLine == null || pick.playerProp.underdogLine === pick.playerProp.line
        ? pick.entryProb
        : null),
    underdogEdge: computeUnderdogEdge(prop),
    rawProb: pick.rawProb,
    probClipped: isClippedPick(pick),
    prop,
  };
}

export function pickToRecord(pick: Pick & { playerProp: PlayerProp }): PickRecord {
  return {
    sport: pick.playerProp.sport,
    league: pick.playerProp.league,
    propType: pick.playerProp.propType,
    direction: pick.playerProp.direction as Direction,
    confidenceScore: pick.confidenceScore,
    status: pick.status as SettlementStatus,
    date: pick.date,
    placedReal: pick.placedReal,
    isDemo: pick.isDemo,
    scoringProfile: pick.scoringProfile,
  };
}

export interface SerializedParlay {
  id: string;
  date: string;
  name: string;
  stake: number;
  payoutMultiplier: number;
  projectedPayout: number;
  actualPayout: number | null;
  profitLoss: number | null;
  status: string;
  placedReal: boolean;
  isDemo: boolean;
  legs: {
    id: string;
    pickId: string;
    status: string;
    playerName: string;
    propType: string;
    direction: Direction;
    line: number;
    confidenceScore: number;
    /** True when line/side are the contract frozen at submission; false for a legacy leg (the pick's played line). */
    frozen: boolean;
  }[];
}

export function serializeParlay(
  parlay: Parlay & {
    legs: (ParlayLeg & { pick: Pick & { playerProp: PlayerProp } })[];
  },
): SerializedParlay {
  return {
    id: parlay.id,
    date: parlay.date,
    name: parlay.name,
    stake: parlay.stake,
    payoutMultiplier: parlay.payoutMultiplier,
    projectedPayout: parlay.projectedPayout,
    actualPayout: parlay.actualPayout,
    profitLoss: parlay.profitLoss,
    status: parlay.status,
    placedReal: parlay.placedReal,
    isDemo: parlay.isDemo,
    // The leg as entered: its frozen contract, or for a legacy leg the line
    // played (Underdog's), not the books' line shown here before 2026-11-30.
    legs: parlay.legs.map((leg) => {
      const d = legDisplay(leg, leg.pick.playerProp);
      return {
        id: leg.id,
        pickId: leg.pickId,
        status: leg.status,
        playerName: d.playerName,
        propType: d.propType,
        direction: d.direction as Direction,
        line: d.line,
        confidenceScore: leg.pick.confidenceScore,
        frozen: d.frozen,
      };
    }),
  };
}

export interface SerializedBankrollEntry {
  id: string;
  date: string;
  entryType: string;
  stake: number;
  payout: number;
  profitLoss: number;
  status: string;
  placedReal: boolean;
  notes: string | null;
  isDemo: boolean;
  pickId: string | null;
}

export interface SerializedTeamPick {
  id: string;
  date: string;
  league: string;
  homeTeam: string;
  awayTeam: string;
  gameStartTime: string | null;
  recommendedSide: TeamSide;
  recommendedTeam: string;
  winProbability: number;
  marketWinProb: number;
  valueEdge: number;
  priceAmerican: number | null;
  confidenceScore: number;
  edgeScore: number;
  riskLevel: RiskLevel;
  rank: number;
  reasoningSummary: string;
  deepDiveAnalysis: string;
  verdict: string;
  scoreBreakdown: TeamScoreBreakdown;
  evidence: EvidenceItem[];
  warnings: string[];
  reasonsFor: string[];
  reasonsAgainst: string[];
  tags: string[];
  userNote: string | null;
  modelVersion: string;
  status: TeamStatus;
  actualWinner: TeamSide | null;
  placedReal: boolean;
  isDemo: boolean;
}

export function serializeTeamPick(t: TeamPick): SerializedTeamPick {
  return {
    id: t.id,
    date: t.date,
    league: t.league,
    homeTeam: t.homeTeam,
    awayTeam: t.awayTeam,
    gameStartTime: t.gameStartTime ? t.gameStartTime.toISOString() : null,
    recommendedSide: t.recommendedSide as TeamSide,
    recommendedTeam: t.recommendedTeam,
    winProbability: t.winProbability,
    marketWinProb: t.marketWinProb,
    valueEdge: t.valueEdge,
    priceAmerican: t.priceAmerican,
    confidenceScore: t.confidenceScore,
    edgeScore: t.edgeScore,
    riskLevel: t.riskLevel as RiskLevel,
    rank: t.rank,
    reasoningSummary: t.reasoningSummary,
    deepDiveAnalysis: t.deepDiveAnalysis,
    verdict: t.verdict,
    scoreBreakdown: safeParse<TeamScoreBreakdown>(t.scoreBreakdownJson, {} as TeamScoreBreakdown),
    evidence: safeParse<EvidenceItem[]>(t.evidenceJson, []),
    warnings: safeParse<string[]>(t.warningsJson, []),
    reasonsFor: safeParse<string[]>(t.reasonsForJson, []),
    reasonsAgainst: safeParse<string[]>(t.reasonsAgainstJson, []),
    tags: safeParse<string[]>(t.tagsJson, []),
    userNote: t.userNote,
    modelVersion: t.modelVersion,
    status: t.status as TeamStatus,
    actualWinner: t.actualWinner as TeamSide | null,
    placedReal: t.placedReal,
    isDemo: t.isDemo,
  };
}

export interface SerializedTeamParlay {
  id: string;
  date: string;
  name: string;
  stake: number;
  combinedDecimal: number;
  combinedAmerican: number;
  projectedPayout: number;
  actualPayout: number | null;
  profitLoss: number | null;
  status: string;
  placedReal: boolean;
  isDemo: boolean;
  legs: {
    id: string;
    teamPickId: string;
    status: string;
    recommendedTeam: string;
    opponent: string;
    side: TeamSide;
    league: string;
    priceAmerican: number | null;
    confidenceScore: number;
  }[];
}

export function serializeTeamParlay(
  parlay: TeamParlay & { legs: (TeamParlayLeg & { teamPick: TeamPick })[] },
): SerializedTeamParlay {
  return {
    id: parlay.id,
    date: parlay.date,
    name: parlay.name,
    stake: parlay.stake,
    combinedDecimal: parlay.combinedDecimal,
    combinedAmerican: parlay.combinedAmerican,
    projectedPayout: parlay.projectedPayout,
    actualPayout: parlay.actualPayout,
    profitLoss: parlay.profitLoss,
    status: parlay.status,
    placedReal: parlay.placedReal,
    isDemo: parlay.isDemo,
    legs: parlay.legs.map((leg) => {
      const side = leg.teamPick.recommendedSide as TeamSide;
      return {
        id: leg.id,
        teamPickId: leg.teamPickId,
        status: leg.status,
        recommendedTeam: leg.teamPick.recommendedTeam,
        opponent: side === "HOME" ? leg.teamPick.awayTeam : leg.teamPick.homeTeam,
        side,
        league: leg.teamPick.league,
        priceAmerican: leg.priceAmerican ?? leg.teamPick.priceAmerican,
        confidenceScore: leg.teamPick.confidenceScore,
      };
    }),
  };
}

export function serializeBankrollEntry(e: BankrollEntry): SerializedBankrollEntry {
  return {
    id: e.id,
    date: e.date,
    entryType: e.entryType,
    stake: e.stake,
    payout: e.payout,
    profitLoss: e.profitLoss,
    status: e.status,
    placedReal: e.placedReal,
    notes: e.notes,
    isDemo: e.isDemo,
    pickId: e.pickId,
  };
}
