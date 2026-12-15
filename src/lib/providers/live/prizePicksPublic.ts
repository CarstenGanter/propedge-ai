import type { Sport } from "@/types";

/**
 * Direct public PrizePicks Projections parser & client ($0, no API key).
 *
 * Why this matters:
 * The Odds API aggregates PrizePicks lines without separating `odds_type`,
 * which can leak discounted Goblin lines (reduced payout multipliers like 1.5x)
 * or Demon lines (boosted payout multipliers) into standard pick'em comparisons.
 *
 * PrizePicks' own public JSON:API payload explicitly exposes:
 *  - `attributes.odds_type`: "standard" | "goblin" | "demon"
 *  - `attributes.is_promo` & `attributes.flash_sale_line_score`: Taco Tuesday & Free Squares
 *
 * Note: PrizePicks sits behind Cloudflare and may return HTTP 403 from server
 * IPs. This client fails gracefully (`{ ok: false, blocked: true }`) and never
 * breaks the app.
 */

export type PrizePicksOddsType = "standard" | "goblin" | "demon";

export interface PrizePicksProjection {
  id: string;
  playerName: string;
  team: string;
  position: string | null;
  sport: Sport;
  propType: string;
  rawStatType: string;
  /** Live pickable line (uses flash_sale_line_score when a promo is active). */
  line: number;
  /** Original pre-discount line if `isPromo` is true and a flash sale lowered it. */
  originalLine: number | null;
  oddsType: PrizePicksOddsType;
  isPromo: boolean;
  startTime: string | null;
}

export interface ParsedPrizePicksBoard {
  /** Standard 1.0× pick'em projections (Goblins & Demons excluded). */
  standard: PrizePicksProjection[];
  /** Discounted promos (Taco Tuesday / Free Squares). */
  promos: PrizePicksProjection[];
  /** High-payout Demon lines (flagged separately; never mixed into standard Flex). */
  demons: PrizePicksProjection[];
  /** Count of Goblin lines filtered out to protect standard Flex math. */
  filteredGoblinCount: number;
  /** Total raw projections parsed for supported stat types. */
  totalParsed: number;
}

const PRIZEPICKS_LEAGUE_ID: Partial<Record<Sport, number>> = {
  NBA: 7,
  NFL: 9,
  MLB: 2,
  NHL: 8,
  WNBA: 3,
  NCAAB: 20,
};

const STAT_TYPE_MAP: Record<string, string> = {
  points: "Points",
  rebounds: "Rebounds",
  assists: "Assists",
  "pts+rebs+asts": "Pts+Reb+Ast",
  "pts+reb+ast": "Pts+Reb+Ast",
  "3-pt made": "3-Pointers Made",
  "3-pointers made": "3-Pointers Made",
  "blks+stls": "Steals+Blocks",
  "stls+blks": "Steals+Blocks",
  "passing yards": "Passing Yards",
  "pass yards": "Passing Yards",
  "rushing yards": "Rushing Yards",
  "rush yards": "Rushing Yards",
  "receiving yards": "Receiving Yards",
  "rec yards": "Receiving Yards",
  receptions: "Receptions",
  "pass tds": "Pass TDs",
  "passing tds": "Pass TDs",
  "pass completions": "Completions",
  completions: "Completions",
  "rush+rec yds": "Rush+Rec Yards",
  "rush+rec yards": "Rush+Rec Yards",
  "pass attempts": "Pass Attempts",
  "rush attempts": "Rush Attempts",
  "total bases": "Total Bases",
  hits: "Hits",
  "pitcher strikeouts": "Strikeouts",
  strikeouts: "Strikeouts",
  rbis: "RBIs",
  runs: "Runs",
  "shots on goal": "Shots on Goal",
  goals: "Goals",
  "goalie saves": "Saves",
  saves: "Saves",
};

export interface PrizePicksRawPayload {
  data?: Array<{
    id?: string;
    type?: string;
    attributes?: {
      line_score?: number | string | null;
      flash_sale_line_score?: number | string | null;
      stat_type?: string | null;
      odds_type?: string | null;
      is_promo?: boolean | null;
      adjusted_odds?: boolean | null;
      start_time?: string | null;
      status?: string | null;
    };
    relationships?: {
      new_player?: { data?: { id?: string; type?: string } | null };
    };
  }>;
  included?: Array<{
    id?: string;
    type?: string;
    attributes?: {
      name?: string | null;
      display_name?: string | null;
      team?: string | null;
      position?: string | null;
    };
  }>;
}

function normalizeOddsType(raw: string | null | undefined): PrizePicksOddsType {
  const s = (raw ?? "standard").trim().toLowerCase();
  if (s === "goblin") return "goblin";
  if (s === "demon") return "demon";
  return "standard";
}

function toFiniteNumber(raw: number | string | null | undefined): number | null {
  if (raw == null || raw === "") return null;
  const n = typeof raw === "number" ? raw : Number(raw);
  return Number.isFinite(n) ? n : null;
}

/**
 * Pure parser for PrizePicks' JSON:API projections response.
 * Separates Standard, Promo (Taco/Free Square), Demon, and drops Goblins.
 */
export function parsePrizePicksProjections(
  payload: PrizePicksRawPayload,
  sport: Sport,
): ParsedPrizePicksBoard {
  const players = new Map<string, { name: string; team: string; position: string | null }>();
  for (const item of payload.included ?? []) {
    if (item.type !== "new_player" || !item.id) continue;
    const name = item.attributes?.display_name ?? item.attributes?.name ?? "";
    if (!name.trim()) continue;
    players.set(item.id, {
      name: name.trim(),
      team: (item.attributes?.team ?? "").trim(),
      position: item.attributes?.position ?? null,
    });
  }

  const standard: PrizePicksProjection[] = [];
  const promos: PrizePicksProjection[] = [];
  const demons: PrizePicksProjection[] = [];
  let filteredGoblinCount = 0;
  let totalParsed = 0;

  for (const row of payload.data ?? []) {
    if (row.type && row.type !== "projection") continue;
    const attrs = row.attributes;
    if (!attrs) continue;
    if (attrs.status && attrs.status !== "pre_game") continue;

    const rawStat = (attrs.stat_type ?? "").trim();
    const propType = STAT_TYPE_MAP[rawStat.toLowerCase()];
    if (!propType) continue;

    const playerId = row.relationships?.new_player?.data?.id;
    const player = playerId ? players.get(playerId) : undefined;
    if (!player) continue;

    const baseLine = toFiniteNumber(attrs.line_score);
    const flashLine = toFiniteNumber(attrs.flash_sale_line_score);
    const isPromo = Boolean(attrs.is_promo) || (flashLine != null && baseLine != null && flashLine < baseLine);
    const activeLine = flashLine ?? baseLine;
    if (activeLine == null) continue;

    const oddsType = normalizeOddsType(attrs.odds_type);
    totalParsed++;

    const proj: PrizePicksProjection = {
      id: row.id ?? `${player.name}-${propType}-${activeLine}`,
      playerName: player.name,
      team: player.team,
      position: player.position,
      sport,
      propType,
      rawStatType: rawStat,
      line: activeLine,
      originalLine: isPromo && flashLine != null && baseLine != null ? baseLine : null,
      oddsType,
      isPromo,
      startTime: attrs.start_time ?? null,
    };

    if (isPromo) {
      promos.push(proj);
      continue;
    }
    if (oddsType === "goblin") {
      filteredGoblinCount++;
      continue;
    }
    if (oddsType === "demon") {
      demons.push(proj);
      continue;
    }
    standard.push(proj);
  }

  return { standard, promos, demons, filteredGoblinCount, totalParsed };
}

export interface FetchPrizePicksResult {
  ok: boolean;
  blocked: boolean;
  board: ParsedPrizePicksBoard;
  error?: string;
}

const EMPTY_BOARD: ParsedPrizePicksBoard = {
  standard: [],
  promos: [],
  demons: [],
  filteredGoblinCount: 0,
  totalParsed: 0,
};

/**
 * Live fetch from PrizePicks' public projections endpoint.
 * Gracefully reports `blocked: true` if Cloudflare returns 403/429.
 */
export async function fetchPrizePicksProjections(sport: Sport): Promise<FetchPrizePicksResult> {
  const leagueId = PRIZEPICKS_LEAGUE_ID[sport];
  if (!leagueId) {
    return {
      ok: false,
      blocked: false,
      board: EMPTY_BOARD,
      error: `PrizePicks public feed does not map sport ${sport}`,
    };
  }

  const url = `https://api.prizepicks.com/projections?league_id=${leagueId}&per_page=500&single_stat=true`;
  try {
    const res = await fetch(url, {
      headers: {
        Accept: "application/json",
        "User-Agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36",
      },
      cache: "no-store",
      signal: AbortSignal.timeout(10_000),
    });

    if (res.status === 403 || res.status === 429) {
      return {
        ok: false,
        blocked: true,
        board: EMPTY_BOARD,
        error: `PrizePicks public endpoint returned HTTP ${res.status} (Cloudflare/rate-limit). Falling back to Odds API / SportsGameOdds.`,
      };
    }
    if (!res.ok) {
      return {
        ok: false,
        blocked: false,
        board: EMPTY_BOARD,
        error: `PrizePicks HTTP ${res.status}`,
      };
    }

    const payload = (await res.json()) as PrizePicksRawPayload;
    return {
      ok: true,
      blocked: false,
      board: parsePrizePicksProjections(payload, sport),
    };
  } catch (err) {
    return {
      ok: false,
      blocked: false,
      board: EMPTY_BOARD,
      error: err instanceof Error ? err.message : "PrizePicks request failed",
    };
  }
}
