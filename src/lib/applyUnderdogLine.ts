import "server-only";
import { underdogLineStamp } from "@/lib/analysis/venues";
import { prisma } from "@/lib/db/client";
import { inferOut, propToScorable } from "@/lib/generate";
import { buildManualLinePrediction } from "@/lib/predictionLog";
import { buildResearchBundle, resolveProviderContext } from "@/lib/providers";
import { analyzeProp, SCORING_MODEL_VERSION } from "@/lib/analysis/scoringEngine";
import { clipRecord } from "@/lib/analysis/probabilityModel";
import { recommendedStake } from "@/lib/analysis/confidenceModel";
import { getSettings } from "@/lib/settings";
import { consensusOf, parseSnapshot, patchSnapshot } from "@/lib/marketSnapshot";
import { decisionQuoteRecord } from "@/lib/decisionRead";

/**
 * Store the line your pick'em app actually offers and re-score the pick against
 * it, because that number — not the sportsbook consensus — is what you play.
 * Shared by the single-pick editor and the bulk slate entry, neither of which
 * should revalidate per row.
 */
export async function applyUnderdogLine(
  pickId: string,
  underdogLine: number | null,
): Promise<{ ok: boolean; confidenceScore?: number; edge?: number | null }> {
  const pick = await prisma.pick.findUnique({
    where: { id: pickId },
    include: { playerProp: true },
  });
  if (!pick) return { ok: false };

  // Record that this line came from the user, so a later fetch never
  // overwrites it. Clearing it hands the field back to the feed.
  const enteredAt = new Date();
  const marketDataJson = pick.playerProp.marketDataJson
    ? patchSnapshot(pick.playerProp.marketDataJson, {
        underdogLineSource: underdogLine != null ? "manual" : undefined,
      })
    : null;
  await prisma.playerProp.update({
    where: { id: pick.playerPropId },
    data: {
      underdogLine,
      ...underdogLineStamp({ line: pick.playerProp.underdogLine }, { line: underdogLine, source: underdogLine != null ? "manual" : null }, enteredAt),
      // Only props priced from the feed carry a snapshot; don't invent one.
      marketDataJson,
    },
  });

  const settings = await getSettings();
  const scorable = propToScorable({ ...pick.playerProp, underdogLine });
  const ctx = resolveProviderContext({
    propIsDemo: pick.isDemo,
    demoMode: settings.demoMode,
    enableWebResearch: settings.enableWebResearch,
  });
  const bundle = await buildResearchBundle(scorable, ctx);
  const analysis = analyzeProp(scorable, bundle, { profile: settings.scoringProfile });

  // The forecast log gets this re-score too, at the typed line: the scoring
  // run's rows are at whatever line was known when it ran.
  const snapshot = parseSnapshot(marketDataJson);
  const previous = await prisma.propPrediction.findFirst({
    where: { playerPropId: pick.playerPropId, source: "live" },
    orderBy: { createdAt: "desc" },
    select: { playerStatus: true, teammateOut: true },
  });
  const forecast = buildManualLinePrediction({
    prop: { ...pick.playerProp, underdogLine },
    modelProbability: analysis.modelProbability,
    modelRawProbability: analysis.modelRawProbability,
    consensus: consensusOf(snapshot),
    snapshot,
    playerStatus: bundle.news?.playerStatus ?? null,
    teammateOut: bundle.news?.teammateAbsencesBoost ?? null,
    previous,
    modelVersion: SCORING_MODEL_VERSION,
    enteredAt,
    kickoff: pick.playerProp.gameStartTime,
    playerOut: (bundle.news?.playerStatus ?? inferOut(pick.playerProp.injuryStatus)) === "out",
  });
  if (forecast) await prisma.propPrediction.create({ data: forecast });

  // Tag the entered line's value relative to the sharp market. Line vs line —
  // never against the synthesised "projection", which is the market's lean in
  // disguise and is nonzero even when the two lines are identical.
  const reference = bundle.market?.marketLine ?? pick.playerProp.line;
  const tags = new Set(analysis.tags);
  let edge: number | null = null;
  if (underdogLine != null) {
    edge = Math.round((scorable.direction === "OVER" ? 1 : -1) * (reference - underdogLine) * 10) / 10;
    if (edge >= 0.4) tags.add("underdog value");
    else if (edge <= -0.4) tags.add("underdog trap");
  }

  await prisma.pick.update({
    where: { id: pickId },
    data: {
      confidenceScore: analysis.confidenceScore,
      marketProb: analysis.marketProbability ?? null,
      ...clipRecord(analysis),
      edgeScore: analysis.edgeScore,
      riskLevel: analysis.riskLevel,
      recommendedStake: recommendedStake(analysis.riskLevel, settings.defaultStake),
      reasoningSummary: analysis.reasoningSummary,
      deepDiveAnalysis: analysis.deepDiveAnalysis,
      verdict: analysis.verdict,
      scoreBreakdownJson: JSON.stringify(analysis.scoreBreakdown),
      evidenceJson: JSON.stringify(analysis.evidence),
      warningsJson: JSON.stringify(analysis.warnings),
      reasonsForJson: JSON.stringify(analysis.reasonsFor),
      reasonsAgainstJson: JSON.stringify(analysis.reasonsAgainst),
      tagsJson: JSON.stringify([...tags]),
      modelVersion: SCORING_MODEL_VERSION,
      scoringProfile: settings.scoringProfile,
      // Typing a line is a decision: record how old the books' quotes were (clearing one is not).
      ...(underdogLine != null ? decisionQuoteRecord(marketDataJson, enteredAt) : {}),
    },
  });

  return { ok: true, confidenceScore: analysis.confidenceScore, edge };
}
