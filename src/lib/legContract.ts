import { playedLine, settleProp } from "@/lib/settlement";
import type { Direction, SettlementStatus } from "@/types";

export const FROZEN_AT_SUBMISSION = "frozen_at_submission";
export const LEGACY_UNFROZEN = "legacy_unfrozen";

/** The frozen contract fields a slip leg carries (ParlayLeg). */
export interface LegContract {
  contractProvenance: string | null;
  submittedLine: number | null;
  submittedDirection: string | null;
  submittedPropType: string | null;
  submittedPlayerName: string | null;
  submittedTeam: string | null;
  submittedModifier: number | null;
  submittedModifierProvenance: string | null;
  submittedModelProb: number | null;
  submittedMarketProb: number | null;
  submittedModelVersion: string | null;
  predictionLogId: string | null;
}

/**
 * Freeze what was actually entered: the line played (Underdog's when entered),
 * side, prop, player, the per-pick payout tag, and the model's and books'
 * probabilities with the forecast row behind them. Read from the pick and prop
 * at the moment the slip is saved; nothing here is ever recomputed.
 */
export function freezeLegContract(
  pick: { confidenceScore: number; scoringProfile: string; marketProb: number | null; modelVersion: string },
  prop: {
    line: number;
    underdogLine: number | null;
    direction: string;
    propType: string;
    playerName: string;
    playerTeamId: string | null;
    underdogPickMultiplier: number | null;
  },
  predictionLogId: string | null,
): LegContract {
  return {
    contractProvenance: FROZEN_AT_SUBMISSION,
    submittedLine: playedLine(prop.line, prop.underdogLine),
    submittedDirection: prop.direction,
    submittedPropType: prop.propType,
    submittedPlayerName: prop.playerName,
    submittedTeam: prop.playerTeamId,
    submittedModifier: prop.underdogPickMultiplier,
    submittedModifierProvenance: prop.underdogPickMultiplier != null ? "user_entered" : null,
    // Confidence is a probability only under the probability model.
    submittedModelProb: pick.scoringProfile === "distribution" ? pick.confidenceScore / 100 : null,
    submittedMarketProb: pick.marketProb,
    submittedModelVersion: pick.modelVersion,
    predictionLogId,
  };
}

export function isFrozen(leg: Pick<LegContract, "contractProvenance" | "submittedLine" | "submittedDirection">): boolean {
  return leg.contractProvenance === FROZEN_AT_SUBMISSION && leg.submittedLine != null && leg.submittedDirection != null;
}

/**
 * A leg's result. A frozen leg is graded on its own submitted line and side
 * against the stat, whatever has since happened to the prop; a legacy leg
 * (saved before the freeze) takes its pick's result. A void — the player did
 * not play — voids every leg on that player, whatever the line.
 */
export function legSettlement(
  leg: Pick<LegContract, "contractProvenance" | "submittedLine" | "submittedDirection">,
  pickStatus: SettlementStatus,
  actualResult: number | null | undefined,
): SettlementStatus {
  if (pickStatus === "void") return "void";
  if (isFrozen(leg) && actualResult != null && Number.isFinite(actualResult)) {
    return settleProp(leg.submittedLine as number, leg.submittedDirection as Direction, actualResult);
  }
  return pickStatus;
}

/** The line and side to show for a leg: its frozen contract, or the pick's played line for a legacy leg. */
export function legDisplay(
  leg: Pick<LegContract, "contractProvenance" | "submittedLine" | "submittedDirection" | "submittedPropType" | "submittedPlayerName">,
  prop: { line: number; underdogLine: number | null; direction: string; propType: string; playerName: string },
): { line: number; direction: string; propType: string; playerName: string; frozen: boolean } {
  if (isFrozen(leg)) {
    return {
      line: leg.submittedLine as number,
      direction: leg.submittedDirection as string,
      propType: leg.submittedPropType ?? prop.propType,
      playerName: leg.submittedPlayerName ?? prop.playerName,
      frozen: true,
    };
  }
  return { line: playedLine(prop.line, prop.underdogLine), direction: prop.direction, propType: prop.propType, playerName: prop.playerName, frozen: false };
}
