"use server";

import { revalidatePath } from "next/cache";
import {
  estimateNflFetch,
  ingestNflSlate,
  prepareNflResearch,
  type NflFetchEstimate,
  type NflIngestSummary,
  type NflPrepareSummary,
} from "@/lib/nfl/ingest";
import { generatePicksForDate, type GenerationSummary } from "@/lib/generate";
import { addPropToBoard, scoreGameProps, type ScoredProp } from "@/lib/addToBoard";
import type { Direction } from "@/types";

function revalidateNfl() {
  for (const p of ["/nfl", "/picks", "/parlays", "/results", "/analytics", "/"]) revalidatePath(p);
}

/** Free: how many credits a fetch for this slate would cost, and whether it's allowed. */
export async function estimateNflFetchAction(date: string, opts?: { allowRefetch?: boolean }): Promise<NflFetchEstimate> {
  return estimateNflFetch(date, { allowRefetch: opts?.allowRefetch });
}

/** Paid (Odds API): pull the slate's props, prep research, generate ranked picks. Once per date unless allowRefetch. */
export async function fetchNflSlateAction(
  date: string,
  opts?: { includeTeamPicks?: boolean; allowRefetch?: boolean },
): Promise<NflIngestSummary> {
  const summary = await ingestNflSlate(date, { includeTeamPicks: opts?.includeTeamPicks, allowRefetch: opts?.allowRefetch });
  revalidateNfl();
  return summary;
}

/** Free: refresh game contexts (injury reports, odds, weather) + defense aggregates. */
export async function refreshNflContextAction(date: string): Promise<NflPrepareSummary> {
  const summary = await prepareNflResearch(date);
  revalidateNfl();
  return summary;
}

/** Free: re-run research + ranking on the props already stored for the slate. */
export async function generateNflPicksAction(date: string): Promise<GenerationSummary> {
  await prepareNflResearch(date);
  const summary = await generatePicksForDate(date);
  revalidateNfl();
  return summary;
}

/** Free: score every stored prop in one game, without touching the board. */
export async function scoreGamePropsAction(date: string, gameId: string): Promise<ScoredProp[]> {
  return scoreGameProps(date, gameId);
}

/**
 * Free: put one prop on the board as a pick, leaving every other pick alone.
 * Unlike a re-rank this is safe after games have started.
 */
export async function addPropToBoardAction(
  propId: string,
  override?: { line?: number; direction?: Direction },
): Promise<{ ok: boolean; error?: string }> {
  const r = await addPropToBoard(propId, override);
  revalidateNfl();
  return { ok: r.ok, error: r.error };
}
