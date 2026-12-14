import type { MarketContext, ScorablePropInput } from "@/types";
import { consensusOf, parseSnapshot } from "@/lib/marketSnapshot";
import { consensusSideProb, readAtLine } from "@/lib/analysis/marketConsensus";
import { demoMarket } from "./demoData";
import type { ProviderContext } from "./config";
import { hasKey } from "./config";

/** Market / projection provider (The Odds API key plugs in later). */
export interface OddsProvider {
  getMarket(prop: ScorablePropInput): Promise<MarketContext | undefined>;
}

export const demoOddsProvider: OddsProvider = {
  async getMarket(prop) {
    return demoMarket(prop);
  },
};

/**
 * Live market. Prefers the market snapshot stored on the prop at ingestion time
 * (from The Odds API) so no extra API credits are spent during analysis. Falls
 * back to a manually-entered projection.
 */
export const liveOddsProvider: OddsProvider = {
  async getMarket(prop) {
    if (prop.marketDataJson) {
      try {
        const m = JSON.parse(prop.marketDataJson) as MarketContext;
        // Read the consensus straight at the line being scored, so the market's
        // price there never depends on the player's own game log.
        // Decided now: quotes older than MAX_QUOTE_AGE_MS are dropped, and with
        // none left there is no market price to score against.
        const consensus = consensusOf(parseSnapshot(prop.marketDataJson), { asOf: Date.now() });
        const read = consensus ? readAtLine(consensus, prop.line) : null;
        // The prop's original line is the market line — use it as a fallback so
        // scoring a different (Underdog) line correctly detects the difference.
        return {
          ...m,
          marketLine: m.marketLine ?? prop.marketLine ?? undefined,
          ...(consensus
            ? {
                // Conditional on no push so whole-number count lines (e.g. PrizePicks 4 Assists)
                // match the venue scanner and don't count pushes as losses on Over / wins on Under.
                probOverAtLine: consensusSideProb(consensus, prop.line, "OVER"),
                atLine: prop.line,
                // This line's own evidence: an exact line needs its own three
                // agreeing groups; a curve read needs the whole market reliable
                // and the line within what the books posted.
                reliable: read!.reliable,
                lineSource: read!.source,
              }
            : // Quotes but none current: the stored price is stale, so it cannot price the line.
              parseSnapshot(prop.marketDataJson)?.consensus
              ? { reliable: false }
              : {}),
          source: m.source ?? "The Odds API",
        };
      } catch {
        // fall through to projection
      }
    }
    if (prop.projection != null) {
      return { projection: prop.projection, source: "manual entry" };
    }
    if (!hasKey("ODDS_API_KEY")) return undefined;
    // Per-prop live fetch is intentionally avoided here to conserve API credits;
    // props ingested via The Odds API already carry their market snapshot.
    return undefined;
  },
};

export function getOddsProvider(ctx: ProviderContext): OddsProvider {
  return ctx.demo ? demoOddsProvider : liveOddsProvider;
}
