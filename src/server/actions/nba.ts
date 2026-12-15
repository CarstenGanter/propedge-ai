"use server";

import { revalidatePath } from "next/cache";
import {
  estimateNbaFetch,
  ingestNbaSlate,
  type NbaFetchEstimate,
  type NbaFetchOptions,
  type NbaIngestSummary,
} from "@/lib/nba/ingest";
import { generatePicksForDate, type GenerationSummary } from "@/lib/generate";
import { addPropToBoard } from "@/lib/addToBoard";
import { fetchLeagueInjuries } from "@/lib/providers/live/espnInjuries";
import { runNbaInjuryWatch } from "@/lib/nba/injuryWatch";
import type { Direction } from "@/types";

function revalidateNba() {
  for (const p of ["/nba", "/picks", "/parlays", "/results", "/analytics", "/"]) revalidatePath(p);
}

/** Free: exact credit estimate for tonight's NBA slate before spending anything. */
export async function estimateNbaFetchAction(date: string, opts?: NbaFetchOptions): Promise<NbaFetchEstimate> {
  return estimateNbaFetch(date, opts);
}

/** Paid (Odds API): fetch NBA props (incl. Underdog & PrizePicks) + rank NBA board. */
export async function fetchNbaSlateAction(date: string, opts?: NbaFetchOptions): Promise<NbaIngestSummary> {
  const summary = await ingestNbaSlate(date, opts);
  revalidateNba();
  return summary;
}

/** Free: re-rank NBA picks from props already stored for this date (never touches NFL picks). */
export async function generateNbaPicksAction(date: string): Promise<GenerationSummary> {
  const summary = await generatePicksForDate(date, { sport: "NBA" });
  revalidateNba();
  return summary;
}

/** Free: add a single stored NBA prop (e.g. a PrizePicks +EV line) directly onto the board. */
export async function addNbaPropToBoardAction(
  propId: string,
  override?: { line?: number; direction?: Direction },
): Promise<{ ok: boolean; error?: string }> {
  const r = await addPropToBoard(propId, override);
  revalidateNba();
  return { ok: r.ok, error: r.error };
}

/** Free (0 credits): force-refresh ESPN's NBA injury report and log any new status flips. */
export async function refreshNbaInjuriesAction(): Promise<{
  total: number;
  out: number;
  questionable: number;
  changes: number;
}> {
  const watchLine = await runNbaInjuryWatch("manual").catch(() => "");
  const list = await fetchLeagueInjuries("basketball", "nba");
  const match = /(\d+)\s+NBA status change/.exec(watchLine);
  revalidateNba();
  return {
    total: list.length,
    out: list.filter((i) => i.status === "out" || i.status === "doubtful").length,
    questionable: list.filter((i) => i.status === "questionable").length,
    changes: match ? Number(match[1]) : 0,
  };
}
