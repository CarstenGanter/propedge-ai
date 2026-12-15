"use server";

import { revalidatePath } from "next/cache";
import { ingestOddsPropsForSport, type OddsIngestResult } from "@/lib/oddsIngest";
import { ingestNflSlate } from "@/lib/nfl/ingest";
import { todayNflSlate } from "@/lib/nfl/slate";
import { ingestNbaSlate } from "@/lib/nba/ingest";
import { todayNbaSlate } from "@/lib/nba/slate";
import type { Sport } from "@/types";
import { withCreditKind } from "@/lib/creditLedger";

const REVALIDATE_PATHS = ["/", "/nfl", "/nba", "/picks", "/research", "/results", "/parlays"];

/**
 * Fetch today's player props for a sport from The Odds API, de-vig them, and
 * store them as props (with a market snapshot) ready to generate picks from.
 * NFL and NBA route through their credit-safe slate ingesters (configured
 * market caps, game caps, refetch protection, and credit floor).
 */
export async function fetchPropsFromOddsApi(
  sport: Sport,
  maxEvents = 6,
): Promise<OddsIngestResult> {
  if (sport === "NFL") {
    const s = await ingestNflSlate(todayNflSlate(), { onlyIfGameday: false });
    for (const p of REVALIDATE_PATHS) revalidatePath(p);
    return {
      ok: s.ok && !s.skipped && !s.error && s.propsImported > 0,
      sport,
      imported: s.propsImported,
      events: s.estimate?.gamesToFetch ?? 0,
      creditsRemaining: s.creditsRemaining,
      dates: [s.date],
      error: s.skipped ? (s.reason ?? "Skipped.") : (s.error ?? s.reason),
    };
  }
  if (sport === "NBA") {
    const s = await ingestNbaSlate(todayNbaSlate());
    for (const p of REVALIDATE_PATHS) revalidatePath(p);
    return {
      ok: s.ok && !s.skipped && !s.error && s.propsImported > 0,
      sport,
      imported: s.propsImported,
      events: s.estimate?.gamesToFetch ?? 0,
      creditsRemaining: s.creditsRemaining,
      dates: [s.date],
      error: s.skipped ? (s.reason ?? "Skipped.") : (s.error ?? s.reason),
    };
  }
  const result = await withCreditKind("manual", () => ingestOddsPropsForSport(sport, maxEvents));
  if (result.ok) {
    for (const p of REVALIDATE_PATHS) revalidatePath(p);
  }
  return result;
}
