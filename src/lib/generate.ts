import "server-only";
import type { PlayerProp, Prisma } from "@prisma/client";
import { prisma } from "@/lib/db/client";
import { getSettings } from "@/lib/settings";
import { analyzeProp, SCORING_MODEL_VERSION } from "@/lib/analysis/scoringEngine";
import { clipRecord } from "@/lib/analysis/probabilityModel";
import { recommendedStake } from "@/lib/analysis/confidenceModel";
import { buildResearchBundle, resolveProviderContext } from "@/lib/providers";
import { prewarmMlb } from "@/lib/providers/live/mlbStats";
import { prewarmEspn } from "@/lib/providers/live/espnPlayerStats";
import type { Direction, ScorablePropInput, Sport } from "@/types";
import { consensusOf, parseSnapshot } from "@/lib/marketSnapshot";
import { buildLivePrediction, type PreviousForecast } from "@/lib/predictionLog";
import { favouredSide } from "@/lib/analysis/marketConsensus";
import { compareRank, onePerPlayer } from "@/lib/analysis/boardSelection";
import { boardRank, boardTier, type BoardTier } from "@/lib/analysis/pickemMath";

const ESPN_STAT_SPORTS = new Set(["NBA", "WNBA", "NCAAB", "NFL", "NHL"]);

export function propToScorable(p: PlayerProp): ScorablePropInput {
  return {
    sport: p.sport,
    league: p.league,
    playerName: p.playerName,
    team: p.team,
    opponent: p.opponent,
    propType: p.propType,
    // Score against the Underdog line when the user has entered it (that's the
    // number actually being bet); otherwise use the sharp-market line.
    line: p.underdogLine ?? p.line,
    marketLine: p.line,
    direction: p.direction as Direction,
    projection: p.projection,
    injuryStatus: p.injuryStatus,
    date: p.date,
    gameId: p.gameId,
    marketDataJson: p.marketDataJson,
  };
}

type Analysis = ReturnType<typeof analyzeProp>;

/**
 * The row a scored prop becomes on the board. Shared by the full re-rank and by
 * adding a single prop from outside the top N, so both produce identical picks.
 */
export function pickCreateData(
  prop: PlayerProp,
  analysis: Analysis,
  entryProb: number | null,
  rank: number,
  settings: { defaultStake: number; scoringProfile: string },
) {
  return {
    playerPropId: prop.id,
    date: prop.date,
    entryProb,
    marketProb: analysis.marketProbability ?? null,
    // The raw probability and whether the 0.33–0.70 clip moved it, so a clipped
    // leg can never be priced at the clip bound.
    ...clipRecord(analysis),
    confidenceScore: analysis.confidenceScore,
    edgeScore: analysis.edgeScore,
    riskLevel: analysis.riskLevel,
    rank,
    recommendedStake: recommendedStake(analysis.riskLevel, settings.defaultStake),
    reasoningSummary: analysis.reasoningSummary,
    deepDiveAnalysis: analysis.deepDiveAnalysis,
    verdict: analysis.verdict,
    scoreBreakdownJson: JSON.stringify(analysis.scoreBreakdown),
    evidenceJson: JSON.stringify(analysis.evidence),
    warningsJson: JSON.stringify(analysis.warnings),
    reasonsForJson: JSON.stringify(analysis.reasonsFor),
    reasonsAgainstJson: JSON.stringify(analysis.reasonsAgainst),
    tagsJson: JSON.stringify(analysis.tags),
    modelVersion: SCORING_MODEL_VERSION,
    scoringProfile: settings.scoringProfile,
    isDemo: prop.isDemo,
    evidence: {
      create: analysis.evidence.map((e) => ({
        category: e.category,
        title: e.title,
        summary: e.summary,
        sourceUrl: e.sourceUrl,
        sourceName: e.sourceName,
        confidenceImpact: e.confidenceImpact,
      })),
    },
  };
}

export interface GenerationSummary {
  date: string;
  created: number;
  evaluated: number;
  /** Picks you had marked as taken that were carried through the re-rank. */
  restoredTaken?: number;
  /** Saved-slip legs re-attached to their new pick rows. */
  relinkedLegs?: number;
  filtered: { reason: string; count: number }[];
}

/**
 * Analyze every available prop for a date and persist the top picks.
 * Regenerates only PENDING picks (settled picks are preserved).
 * When `opts.sport` is provided, only that sport's pending props/picks are rebuilt
 * so another sport's board on the same date (e.g. NFL on Sunday) is untouched.
 */
export async function generatePicksForDate(
  date: string,
  opts?: { sport?: Sport },
): Promise<GenerationSummary> {
  const settings = await getSettings();
  const enabled = new Set(settings.sportsEnabled.map((s) => s.toLowerCase()));
  const sportFilter = opts?.sport;
  const pickScope = sportFilter ? { date, status: "pending", playerProp: { sport: sportFilter } } : { date, status: "pending" };

  const props = await prisma.playerProp.findMany({
    where: sportFilter ? { date, sport: sportFilter, status: "pending" } : { date, status: "pending" },
  });

  // Picks you marked as taken must survive a re-rank. The marking belongs to the
  // prop, but the Pick row is recreated below (and its bankroll entry cascades
  // away with it), so capture both first and restore them after.
  const takenBefore = await prisma.pick.findMany({
    where: { ...pickScope, placedReal: true },
    select: { playerPropId: true, bankrollEntries: { where: { entryType: "single" }, select: { stake: true, placedReal: true } } },
  });
  const takenStakes = new Map<string, { stake: number | null; placedReal: boolean }>();
  for (const t of takenBefore) {
    const entry = t.bankrollEntries[0];
    takenStakes.set(t.playerPropId, { stake: entry?.stake ?? null, placedReal: entry?.placedReal ?? true });
  }

  // Saved slips must survive a re-rank too. ParlayLeg cascades when its Pick is
  // deleted, which silently emptied slips and left them pending forever with
  // their stake stranded in the bankroll. Legs belong to the prop, so remember
  // which parlay wanted which prop and rebuild them against the new pick rows.
  const legsBefore = await prisma.parlayLeg.findMany({
    where: { pick: pickScope },
    select: { parlayId: true, pickId: true, status: true, pick: { select: { playerPropId: true } } },
  });
  const legsByProp = new Map<string, { parlayId: string; status: string }[]>();
  for (const l of legsBefore) {
    const list = legsByProp.get(l.pick.playerPropId) ?? [];
    list.push({ parlayId: l.parlayId, status: l.status });
    legsByProp.set(l.pick.playerPropId, list);
  }

  // Closing lines are captured once, near kickoff, and cost credits. A re-rank
  // after that point used to delete them along with the pick rows.
  const closingBefore = await prisma.pick.findMany({
    where: { ...pickScope, closingProb: { not: null } },
    select: { playerPropId: true, closingProb: true, closingCapturedAt: true },
  });
  const closingByProp = new Map(closingBefore.map((c) => [c.playerPropId, c]));

  // Drop existing pending picks for the date (scoped to sport when requested) so we can re-rank cleanly.
  await prisma.pick.deleteMany({ where: pickScope });

  // Pre-warm live game logs concurrently so the scoring loop hits cache.
  if (!settings.demoMode && settings.enableWebResearch) {
    const mlb = props.filter((p) => p.sport === "MLB");
    if (mlb.length > 0) {
      await prewarmMlb(
        mlb.map((p) => p.playerName),
        [...new Set(mlb.map((p) => p.propType))],
      );
    }
    const espn = props.filter((p) => ESPN_STAT_SPORTS.has(p.sport));
    if (espn.length > 0) {
      await prewarmEspn(
        espn.map((p) => ({
          sport: p.sport,
          league: p.league,
          playerName: p.playerName,
          team: p.team,
          opponent: p.opponent,
          propType: p.propType,
          date: p.date,
        })),
      );
    }
  }

  // Skip props that already have a settled pick (avoid duplicates).
  const settledPickProps = await prisma.pick.findMany({
    where: { date, status: { not: "pending" } },
    select: { playerPropId: true },
  });
  const alreadySettled = new Set(settledPickProps.map((p) => p.playerPropId));

  const filters: Record<string, number> = {
    "Sport disabled": 0,
    "Player OUT": 0,
    "Insufficient data / low volume": 0,
    "Below confidence threshold": 0,
    "No books' price to judge it by": 0,
    "Already has a settled pick": 0,
  };
  // Under the probability model the confidence IS a probability that tracks the
  // books, so a 55% floor keeps only lopsided favourites — Underdog's most
  // expensive picks — and hides every yardage prop. See boardSelection.ts.
  const probabilityBoard = settings.scoringProfile === "distribution";

  interface Candidate {
    prop: PlayerProp;
    analysis: ReturnType<typeof analyzeProp>;
    entryProb: number | null;
    /** At least three independent books priced it, at a line within what they posted. */
    reliable: boolean;
    /** The books' price at the line played, or the curve between their lines; null with no current read. */
    lineSource: "EXACT_LINE" | "CURVE" | null;
  }
  const candidates: Candidate[] = [];

  // The forecast log: every scored prop, pick or not, so the model can be
  // scored against the market. The previous live forecast of each prop is what
  // the "news" edge-source rule compares against.
  const forecasts: Prisma.PropPredictionCreateManyInput[] = [];
  const previousForecasts = new Map<string, PreviousForecast>();
  for (const f of await prisma.propPrediction.findMany({
    where: { source: "live", playerPropId: { in: props.map((p) => p.id) } },
    orderBy: { createdAt: "desc" },
    select: { playerPropId: true, playerStatus: true, teammateOut: true },
  })) {
    if (!previousForecasts.has(f.playerPropId)) previousForecasts.set(f.playerPropId, f);
  }

  let sideFlips = 0;
  for (const prop of props) {
    if (alreadySettled.has(prop.id)) {
      filters["Already has a settled pick"]++;
      continue;
    }
    if (!sportFilter && enabled.size > 0 && !enabled.has(prop.sport.toLowerCase())) {
      filters["Sport disabled"]++;
      continue;
    }

    // Judge each prop on the side the books favour at the line actually played
    // (Underdog's, once known) — it can differ from their lean at their own
    // line. A prop you bet keeps the side you bet, and so does one you entered
    // a payout for: Underdog pays Higher and Lower differently, and the payout
    // typed belongs to the side shown. Flipping it would pair one side's odds
    // with the other side's payout — on 2026-10-08 that would have shown
    // Flournoy Higher 24.5 "green" at 1.40 using Lower's 2.38x.
    const snapshot = parseSnapshot(prop.marketDataJson);
    const consensus = consensusOf(snapshot);
    if (
      consensus &&
      prop.underdogPickMultiplier == null &&
      !takenStakes.has(prop.id) &&
      !legsByProp.has(prop.id)
    ) {
      const side = favouredSide(consensus, prop.underdogLine ?? prop.line);
      if (side !== prop.direction) {
        await prisma.playerProp.update({ where: { id: prop.id }, data: { direction: side } });
        prop.direction = side;
        sideFlips++;
      }
    }

    const ctx = resolveProviderContext({
      propIsDemo: prop.isDemo,
      demoMode: settings.demoMode,
      enableWebResearch: settings.enableWebResearch,
    });
    const bundle = await buildResearchBundle(propToScorable(prop), ctx);
    const analysis = analyzeProp(propToScorable(prop), bundle, {
      profile: settings.scoringProfile,
    });

    // Filter: player ruled OUT (news or manual status), unless evidence overrides.
    const status = bundle.news?.playerStatus ?? inferOut(prop.injuryStatus);
    if (status === "out") {
      filters["Player OUT"]++;
      continue;
    }

    const forecast = buildLivePrediction({
      prop,
      modelProbability: analysis.modelProbability,
      modelRawProbability: analysis.modelRawProbability,
      consensus,
      snapshot,
      playerStatus: bundle.news?.playerStatus ?? null,
      teammateOut: bundle.news?.teammateAbsencesBoost ?? null,
      previous: previousForecasts.get(prop.id) ?? null,
      modelVersion: SCORING_MODEL_VERSION,
    });
    if (forecast) forecasts.push(forecast);

    // Filter: low volume / insufficient data. A real market snapshot (no-vig
    // probability / projection) counts as sufficient on its own.
    const hasMarket =
      bundle.market?.noVigProbOver != null || bundle.market?.projection != null;
    const games = bundle.playerStats?.recentGames?.length ?? 0;
    if (!hasMarket && (analysis.dataCompleteness < 0.25 || (games > 0 && games < 3))) {
      filters["Insufficient data / low volume"]++;
      continue;
    }

    // Filter: below the configured minimum confidence — or, under the
    // probability model, no books' price to judge the pick against.
    if (probabilityBoard) {
      if (analysis.marketProbability == null) {
        filters["No books' price to judge it by"]++;
        continue;
      }
    } else if (analysis.confidenceScore < settings.minConfidenceThreshold) {
      filters["Below confidence threshold"]++;
      continue;
    }

    // Remember whose team the player is actually on. `prop.team` is the home
    // side for Odds-API props, so it cannot answer "are these two team-mates?",
    // which pick'em entries are not allowed to contain.
    const resolvedTeamId = bundle.playerStats?.playerTeamId;
    if (resolvedTeamId && resolvedTeamId !== prop.playerTeamId) {
      await prisma.playerProp.update({ where: { id: prop.id }, data: { playerTeamId: resolvedTeamId } });
      prop.playerTeamId = resolvedTeamId;
    }
    // And who the player is, by id, so grading never rests on a spelling.
    const resolvedAthleteId = prop.sport === "NFL" ? bundle.playerStats?.espnAthleteId : undefined;
    if (resolvedAthleteId && resolvedAthleteId !== prop.espnAthleteId) {
      await prisma.playerProp.update({ where: { id: prop.id }, data: { espnAthleteId: resolvedAthleteId } });
      prop.espnAthleteId = resolvedAthleteId;
    }

    // Entry line for CLV: no-vig probability of the chosen side at pick time.
    const entryProb = clvEntryProb(bundle.market?.probOverAtLine ?? bundle.market?.noVigProbOver, prop.direction as Direction);
    candidates.push({ prop, analysis, entryProb, reliable: bundle.market?.reliable !== false, lineSource: bundle.market?.lineSource ?? null });
  }

  if (forecasts.length > 0) await prisma.propPrediction.createMany({ data: forecasts });

  let selected: Candidate[];
  if (probabilityBoard) {
    // v2.0.0: a strict +EV shortlist (boardSelection.ts). Playable and candidate
    // picks only, by expected value then the books' edge over break-even;
    // passes are counted by reason and left off the board.
    const tiers = new Map<Candidate, BoardTier>();
    for (const c of candidates) {
      tiers.set(
        c,
        boardTier({
          books: c.analysis.marketProbability ?? null,
          payout: c.prop.underdogPickMultiplier,
          reliable: c.reliable,
          source: c.lineSource,
          direction: c.prop.direction as Direction,
          underdogLine: c.prop.underdogLine,
          booksLine: c.prop.line,
        }),
      );
    }
    const key = (c: Candidate) => boardRank(tiers.get(c)!, c.analysis.marketProbability ?? null, c.prop.underdogPickMultiplier);
    const kept = candidates.filter((c) => {
      const t = tiers.get(c)!;
      if (t.tier !== "pass") return true;
      const why = `Pass / no edge: ${t.passWhy ?? t.reason}`;
      filters[why] = (filters[why] ?? 0) + 1;
      return false;
    });
    kept.sort((a, b) => compareRank(key(a), key(b)) || b.analysis.confidenceScore - a.analysis.confidenceScore);
    selected = onePerPlayer(kept, (c) => c.prop.playerName).slice(0, settings.maxDailyPicks);
  } else {
    candidates.sort(
      (a, b) =>
        b.analysis.confidenceScore - a.analysis.confidenceScore ||
        b.analysis.edgeScore - a.analysis.edgeScore,
    );
    selected = candidates.slice(0, settings.maxDailyPicks);
  }

  // The selection, plus anything you took or put in a slip. Those are real
  // bets; letting a re-rank drop them orphaned slips and stranded stakes.
  const committed = (id: string) => takenStakes.has(id) || legsByProp.has(id);
  const chosenIds = new Set(selected.map((c) => c.prop.id));
  const top = [...selected, ...candidates.filter((c) => !chosenIds.has(c.prop.id) && committed(c.prop.id))];

  let rank = 1;
  let restored = 0;
  let relinkedLegs = 0;
  for (const { prop, analysis, entryProb } of top) {
    const wasTaken = takenStakes.get(prop.id);
    const closing = closingByProp.get(prop.id);
    const created = await prisma.pick.create({
      data: {
        ...pickCreateData(prop, analysis, entryProb, rank++, settings),
        placedReal: wasTaken != null,
        closingProb: closing?.closingProb ?? null,
        closingCapturedAt: closing?.closingCapturedAt ?? null,
      },
    });

    // Re-attach the bankroll entry that cascaded away with the old pick row.
    if (wasTaken) {
      await prisma.bankrollEntry.create({
        data: {
          date,
          pickId: created.id,
          entryType: "single",
          stake: wasTaken.stake ?? created.recommendedStake,
          payout: 0,
          profitLoss: 0,
          status: "pending",
          placedReal: wasTaken.placedReal,
          isDemo: prop.isDemo,
        },
      });
      restored++;
    }

    // Re-attach this prop's slip legs to the pick row that replaced the old one.
    for (const leg of legsByProp.get(prop.id) ?? []) {
      await prisma.parlayLeg.create({
        data: { parlayId: leg.parlayId, pickId: created.id, status: leg.status },
      });
      relinkedLegs++;
    }
    legsByProp.delete(prop.id);
  }

  // Any slip leg whose prop no longer makes the board would leave the slip
  // unsettleable, so say so rather than losing it quietly.
  const orphanedLegs = [...legsByProp.values()].reduce((n, l) => n + l.length, 0);
  if (orphanedLegs > 0) {
    filters[`Slip legs dropped from the board (saved slips affected)`] = orphanedLegs;
  }

  // A pick you took that no longer clears the bar would silently vanish — say so.
  const droppedTaken = [...takenStakes.keys()].filter(
    (propId) => !top.some((t) => t.prop.id === propId),
  ).length;
  if (droppedTaken > 0) {
    filters[`Dropped from the board but you had taken ${droppedTaken}`] = droppedTaken;
  }
  if (sideFlips > 0) {
    filters["Switched to the side the books favour at Underdog's line"] = sideFlips;
  }

  return {
    date,
    created: top.length,
    restoredTaken: restored,
    relinkedLegs,
    evaluated: props.length,
    filtered: Object.entries(filters)
      .filter(([, count]) => count > 0)
      .map(([reason, count]) => ({ reason, count })),
  };
}

export function inferOut(raw?: string | null): "out" | undefined {
  if (raw && raw.toLowerCase().includes("out")) return "out";
  return undefined;
}

/** No-vig probability of the chosen side (OVER or UNDER) for CLV tracking. */
export function clvEntryProb(
  noVigProbOver: number | null | undefined,
  direction: Direction,
): number | null {
  if (noVigProbOver == null || !Number.isFinite(noVigProbOver)) return null;
  return direction === "OVER" ? noVigProbOver : 1 - noVigProbOver;
}
