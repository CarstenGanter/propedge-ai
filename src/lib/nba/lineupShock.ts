import { teamsMatch } from "@/lib/utils/teamName";
import type { InjuryStatus, PlayerInjuryEntry } from "@/lib/providers/live/espnInjuries";
import type { NbaGame } from "./schedule";

export type NbaStarTier = "star" | "starter" | "rotation";
export type ShockUrgency = "hot" | "star_out" | "gtd_watch";

export interface NbaPlayerBaseline {
  playerName: string;
  teamName: string | null;
  ptsLine: number | null;
  rebLine: number | null;
  astLine: number | null;
  /** Combined Points + Rebounds + Assists baseline when available. */
  praLine: number | null;
}

export interface NbaStatusFlip {
  eventId: string;
  team: string;
  playerName: string;
  fromStatus: string | null;
  toStatus: string;
  detectedAtISO: string;
}

export interface ShockedNbaPlayer {
  playerName: string;
  teamName: string;
  position: string | null;
  status: InjuryStatus;
  detail: string;
  tier: NbaStarTier;
  baselinePts: number | null;
  baselinePra: number | null;
  /** True when the player flipped to Out/Doubtful recently (the PrizePicks lag window). */
  freshFlip: boolean;
  fromStatus: string | null;
  detectedAtISO: string | null;
  minutesSinceFlip: number | null;
}

export interface TeammateBeneficiary {
  playerName: string;
  teamName: string;
  baselinePts: number | null;
  baselineReb: number | null;
  baselineAst: number | null;
  baselinePra: number | null;
}

export interface NbaLineupShockAlert {
  eventId: string;
  date: string;
  tipoffISO: string;
  minutesToTipoff: number;
  awayAbbr: string;
  homeAbbr: string;
  awayName: string;
  homeName: string;
  urgency: ShockUrgency;
  /** Highest-impact shocked player driving the alert. */
  headline: string;
  players: ShockedNbaPlayer[];
  beneficiaries: TeammateBeneficiary[];
  /** Default 3-credit snipe markets for this game. */
  recommendedMarkets: string[];
  /** True when this game already has props fetched AFTER the latest injury flip. */
  fetchedAfterFlip: boolean;
  lastFetchedISO: string | null;
}

/** A flip to Out/Doubtful detected within this window before tipoff is a "HOT" PrizePicks lag window. */
export const HOT_FLIP_AGE_MINUTES = 120;
export const HOT_TIPOFF_HORIZON_MINUTES = 240;

function normPlayer(s: string): string {
  return s
    .toLowerCase()
    .replace(/\b(jr|sr|ii|iii|iv|v)\b\.?/g, "")
    .replace(/[^a-z0-9\s]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

/** Classify a player's usage/star impact from stored historical prop lines (zero extra API calls). */
export function classifyNbaStarTier(baseline: NbaPlayerBaseline | undefined): NbaStarTier {
  if (!baseline) return "rotation";
  const pts = baseline.ptsLine ?? 0;
  const pra = baseline.praLine ?? 0;
  if (pts >= 18.5 || pra >= 27) return "star";
  if (pts >= 11.5 || pra >= 18) return "starter";
  return "rotation";
}

const TIER_RANK: Record<NbaStarTier, number> = { star: 3, starter: 2, rotation: 1 };
const URGENCY_RANK: Record<ShockUrgency, number> = { hot: 3, star_out: 2, gtd_watch: 1 };

/**
 * Pure NBA Star-Out Lineup Shock detector (tested).
 * Identifies upcoming games where a star or starter was just ruled Out (HOT lag window),
 * is confirmed Out/Doubtful, or is a high-usage GTD worth monitoring near tipoff, and
 * surfaces active teammates likely to absorb vacated usage/rebounds/assists.
 */
export function detectNbaLineupShocks(input: {
  date: string;
  games: NbaGame[];
  injuries: PlayerInjuryEntry[];
  flips: NbaStatusFlip[];
  baselines: NbaPlayerBaseline[];
  lastFetchedByEvent: Map<string, string>;
  now?: Date;
}): NbaLineupShockAlert[] {
  const now = input.now ?? new Date();
  const nowMs = now.getTime();

  const baselineByPlayer = new Map<string, NbaPlayerBaseline>();
  for (const b of input.baselines) baselineByPlayer.set(normPlayer(b.playerName), b);

  // Latest flip per `${eventId}|${normPlayer}`
  const flipByKey = new Map<string, NbaStatusFlip>();
  for (const f of input.flips) {
    const key = `${f.eventId}|${normPlayer(f.playerName)}`;
    const prev = flipByKey.get(key);
    if (!prev || f.detectedAtISO > prev.detectedAtISO) flipByKey.set(key, f);
  }

  const alerts: NbaLineupShockAlert[] = [];

  for (const game of input.games) {
    if (game.completed) continue;
    const tipMs = Date.parse(game.tipoffISO);
    if (!Number.isFinite(tipMs)) continue;
    const minutesToTipoff = Math.round((tipMs - nowMs) / 60_000);
    // Ignore games that already tipped off.
    if (minutesToTipoff < -5) continue;

    const gameInjuries = input.injuries.filter(
      (i) =>
        i.status !== "active" &&
        (teamsMatch(i.teamName, game.away.name) || teamsMatch(i.teamName, game.home.name)),
    );
    if (gameInjuries.length === 0) continue;

    const shockedPlayers: ShockedNbaPlayer[] = [];
    for (const inj of gameInjuries) {
      const base = baselineByPlayer.get(normPlayer(inj.playerName));
      const tier = classifyNbaStarTier(base);
      const flip = flipByKey.get(`${game.eventId}|${normPlayer(inj.playerName)}`);
      const flipMs = flip ? Date.parse(flip.detectedAtISO) : NaN;
      const minutesSinceFlip = Number.isFinite(flipMs) ? Math.max(0, Math.round((nowMs - flipMs) / 60_000)) : null;

      const isOutOrDoubtful = inj.status === "out" || inj.status === "doubtful";
      const transitionedToOut =
        flip != null &&
        (flip.toStatus === "out" || flip.toStatus === "doubtful") &&
        flip.fromStatus != null &&
        flip.fromStatus !== "out" &&
        flip.fromStatus !== "doubtful" &&
        flip.fromStatus !== "cleared";

      // A "hot" flip is either a confirmed status downgrade to Out/Doubtful within HOT_FLIP_AGE_MINUTES,
      // OR a Star/Starter newly appearing as Out within 90 min while tipoff is under 4 hours away.
      const freshFlip =
        isOutOrDoubtful &&
        minutesSinceFlip != null &&
        minutesSinceFlip <= HOT_FLIP_AGE_MINUTES &&
        (transitionedToOut || (tier !== "rotation" && minutesToTipoff <= HOT_TIPOFF_HORIZON_MINUTES));

      // Keep every Out/Doubtful player (if Star/Starter or fresh flip) and every Star/Starter GTD.
      const worthAlerting =
        freshFlip ||
        (isOutOrDoubtful && tier !== "rotation") ||
        (inj.status === "questionable" && tier === "star") ||
        (inj.status === "questionable" && tier === "starter" && minutesToTipoff <= HOT_TIPOFF_HORIZON_MINUTES);

      if (!worthAlerting) continue;

      shockedPlayers.push({
        playerName: inj.playerName,
        teamName: inj.teamName,
        position: inj.position ?? null,
        status: inj.status,
        detail: inj.detail,
        tier,
        baselinePts: base?.ptsLine ?? null,
        baselinePra: base?.praLine ?? null,
        freshFlip,
        fromStatus: flip?.fromStatus ?? null,
        detectedAtISO: flip?.detectedAtISO ?? null,
        minutesSinceFlip,
      });
    }

    if (shockedPlayers.length === 0) continue;

    shockedPlayers.sort(
      (a, b) =>
        (a.freshFlip ? 0 : 1) - (b.freshFlip ? 0 : 1) ||
        (a.status === "out" ? 0 : a.status === "doubtful" ? 1 : 2) -
          (b.status === "out" ? 0 : b.status === "doubtful" ? 1 : 2) ||
        TIER_RANK[b.tier] - TIER_RANK[a.tier] ||
        (b.baselinePra ?? b.baselinePts ?? 0) - (a.baselinePra ?? a.baselinePts ?? 0),
    );

    const hasHot = shockedPlayers.some((p) => p.freshFlip);
    const hasOutStar = shockedPlayers.some((p) => p.status === "out" || p.status === "doubtful");
    const urgency: ShockUrgency = hasHot ? "hot" : hasOutStar ? "star_out" : "gtd_watch";

    const lead = shockedPlayers[0];
    const ptsTag = lead.baselinePts != null ? ` · ~${lead.baselinePts.toFixed(1)} pts` : "";
    const tierTag = lead.tier === "star" ? "STAR" : lead.tier === "starter" ? "STARTER" : "ROTATION";
    const actionLabel = lead.freshFlip
      ? `JUST RULED ${lead.status.toUpperCase()}`
      : lead.status === "questionable"
        ? "GTD WATCH"
        : `${lead.status.toUpperCase()}`;
    const headline = `${lead.playerName} (${tierTag}${ptsTag}) ${actionLabel}`;

    // Find active teammates on affected team(s) who are NOT listed as out/doubtful.
    const outNames = new Set(
      gameInjuries
        .filter((i) => i.status === "out" || i.status === "doubtful")
        .map((i) => normPlayer(i.playerName)),
    );
    const affectedTeams = [...new Set(shockedPlayers.map((p) => p.teamName))];
    const beneficiaries: TeammateBeneficiary[] = input.baselines
      .filter(
        (b) =>
          b.teamName != null &&
          affectedTeams.some((t) => teamsMatch(b.teamName!, t)) &&
          !outNames.has(normPlayer(b.playerName)),
      )
      .sort((a, b) => (b.praLine ?? b.ptsLine ?? 0) - (a.praLine ?? a.ptsLine ?? 0))
      .slice(0, 4)
      .map((b) => ({
        playerName: b.playerName,
        teamName: b.teamName!,
        baselinePts: b.ptsLine,
        baselineReb: b.rebLine,
        baselineAst: b.astLine,
        baselinePra: b.praLine,
      }));

    const lastFetchedISO = input.lastFetchedByEvent.get(game.eventId) ?? null;
    const latestFlipISO = shockedPlayers
      .map((p) => p.detectedAtISO)
      .filter((x): x is string => x != null)
      .sort()
      .at(-1);
    const fetchedAfterFlip =
      lastFetchedISO != null && (latestFlipISO == null || Date.parse(lastFetchedISO) >= Date.parse(latestFlipISO));

    alerts.push({
      eventId: game.eventId,
      date: input.date,
      tipoffISO: game.tipoffISO,
      minutesToTipoff,
      awayAbbr: game.away.abbr || game.away.name,
      homeAbbr: game.home.abbr || game.home.name,
      awayName: game.away.name,
      homeName: game.home.name,
      urgency,
      headline,
      players: shockedPlayers,
      beneficiaries,
      recommendedMarkets: ["Points", "Rebounds", "Assists"],
      fetchedAfterFlip,
      lastFetchedISO,
    });
  }

  return alerts.sort(
    (a, b) =>
      URGENCY_RANK[b.urgency] - URGENCY_RANK[a.urgency] ||
      TIER_RANK[b.players[0].tier] - TIER_RANK[a.players[0].tier] ||
      a.minutesToTipoff - b.minutesToTipoff,
  );
}
