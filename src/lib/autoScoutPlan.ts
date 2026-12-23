import type {
  BestFlexSlipSelection,
  CrossSportPrizePicksEdge,
  FlexCorrelationNote,
} from "@/lib/prizePicksFlexBuilder";
import { detectFlexCorrelationWarnings, MIN_ENTRY, selectBestFlexSlip } from "@/lib/prizePicksFlexBuilder";
import type { PickemVenue } from "@/lib/prizePicksScanner";
import { RELIABLE_MIN_GROUPS } from "@/lib/analysis/marketConsensus";
import { UNDERDOG_FLEX_PAYOUTS } from "@/lib/analysis/pickemMath";
import { PRIZEPICKS_FLEX_PAYOUTS } from "@/lib/settlement";

/**
 * Pure Auto-Scout planner:
 *  - Groups today's upcoming NFL, NBA, and NHL games into kickoff/tipoff/puck-drop waves
 *  - Triggers an automatic slate fetch ONLY 25–65 min before a wave starts
 *    (when inactives/lineups are out, with plenty of time to tap Submit)
 *  - Never double-fetches the same wave
 *  - Evaluates BOTH PrizePicks (5/6-Flex) and Underdog (5/6-Flex Insured, 53.82% bar)
 *    using slip-level +3% EV so strong anchors pair cleanly with strictly +EV filler legs
 *  - Only uses legs three books priced at that line (or at both half-lines around it); curve legs never trigger a PLAY
 *  - Automatically strips negative-correlation same-team pairs before recommending
 *  - Computes Quarter-Kelly stake capped at the user's hard max ($5 default)
 */

export const AUTO_SCOUT_MIN_LEAD_MIN = 25;
export const AUTO_SCOUT_MAX_LEAD_MIN = 65;
export const AUTO_SCOUT_MIN_SLIP_EV = 0.03; // Require at least +3% net Flex EV before pinging

export type ScoutSport = "NFL" | "NBA" | "NHL";

export interface UpcomingGameWindow {
  sport: ScoutSport;
  eventId: string;
  label: string;
  commenceMs: number;
}

export interface ScoutWaveDecision {
  sport: ScoutSport;
  /** Stable dedup key per sport + date + start-hour wave bucket (e.g. "NHL:2026-12-20:00"). */
  waveKey: string;
  shouldFetch: boolean;
  reason: string;
  gamesInWave: number;
  minutesToFirstGame: number | null;
}

/**
 * Decide whether Auto-Scout should fetch a sport's slate right now.
 * Pure & deterministic so it is exhaustively unit-tested and never wastes credits.
 */
export function decideSportWaveFetch(input: {
  sport: ScoutSport;
  slateDate: string;
  games: UpcomingGameWindow[];
  nowMs: number;
  fetchedWaveKeys: ReadonlySet<string>;
}): ScoutWaveDecision {
  const upcoming = input.games
    .filter((g) => g.commenceMs > input.nowMs)
    .sort((a, b) => a.commenceMs - b.commenceMs);

  if (upcoming.length === 0) {
    return {
      sport: input.sport,
      waveKey: `${input.sport}:${input.slateDate}:none`,
      shouldFetch: false,
      reason: `no upcoming ${input.sport} games left on ${input.slateDate}`,
      gamesInWave: 0,
      minutesToFirstGame: null,
    };
  }

  // Group games starting within 75 minutes of the earliest upcoming game as one "wave".
  const firstMs = upcoming[0].commenceMs;
  const waveGames = upcoming.filter((g) => g.commenceMs - firstMs <= 75 * 60_000);
  const waveHourUtc = new Date(firstMs).getUTCHours();
  const waveKey = `${input.sport}:${input.slateDate}:${String(waveHourUtc).padStart(2, "0")}`;
  const minutesToFirstGame = Math.round((firstMs - input.nowMs) / 60_000);

  if (input.fetchedWaveKeys.has(waveKey)) {
    return {
      sport: input.sport,
      waveKey,
      shouldFetch: false,
      reason: `wave ${waveKey} already fetched`,
      gamesInWave: waveGames.length,
      minutesToFirstGame,
    };
  }

  if (minutesToFirstGame > AUTO_SCOUT_MAX_LEAD_MIN) {
    return {
      sport: input.sport,
      waveKey,
      shouldFetch: false,
      reason: `next ${input.sport} wave starts in ${minutesToFirstGame} min (waits until ≤ ${AUTO_SCOUT_MAX_LEAD_MIN} min)`,
      gamesInWave: waveGames.length,
      minutesToFirstGame,
    };
  }

  if (minutesToFirstGame < AUTO_SCOUT_MIN_LEAD_MIN) {
    return {
      sport: input.sport,
      waveKey,
      shouldFetch: false,
      reason: `next ${input.sport} wave starts in ${minutesToFirstGame} min (< ${AUTO_SCOUT_MIN_LEAD_MIN} min cutoff — too close to lock)`,
      gamesInWave: waveGames.length,
      minutesToFirstGame,
    };
  }

  return {
    sport: input.sport,
    waveKey,
    shouldFetch: true,
    reason: `trigger window open (${waveGames.length} ${input.sport} game(s) in ${minutesToFirstGame} min)`,
    gamesInWave: waveGames.length,
    minutesToFirstGame,
  };
}

/**
 * Compute Quarter-Kelly stake capped cleanly at the user's hard max stake (default $5).
 * Returns $0 when EV is below the minimum bar (`minEv`), or when the bankroll
 * can't cover the $1 minimum entry.
 */
export function computeCappedStake(input: {
  bankroll: number;
  quarterKellyFraction: number;
  ev: number;
  maxStake: number;
  minEv?: number;
}): number {
  const minEv = input.minEv ?? AUTO_SCOUT_MIN_SLIP_EV;
  if (!(input.ev >= minEv) || !(input.quarterKellyFraction > 0) || !(input.bankroll >= MIN_ENTRY)) return 0;
  const maxStake = Math.max(MIN_ENTRY, input.maxStake);
  const raw = input.bankroll * input.quarterKellyFraction;
  const clamped = Math.min(maxStake, Math.max(MIN_ENTRY, raw));
  // Round to nearest $0.50 for clean PrizePicks / Underdog entry sizing.
  return Math.round(clamped * 2) / 2;
}

export interface AutoScoutRecommendation {
  venue: PickemVenue;
  action: "PLAY" | "PASS";
  reason: string;
  selection: BestFlexSlipSelection;
  correlationNotes: FlexCorrelationNote[];
  stake: number;
  /** Stable fingerprint so Auto-Scout never pings the exact same slip twice. */
  fingerprint: string;
  /** Legs above break-even that too few books priced (curve, or thin half-lines), left out of the slip (see isPlayableLeg). */
  heldBackLegs: number;
}

const formatDollars = (n: number) => `${n < 0 ? "-" : ""}$${Math.abs(n).toFixed(2)}`;

/**
 * Whether a leg may go into a PLAY alert: three independent books must have
 * priced its line, or each of the half-lines around it. A CURVE leg is our own translation from other lines, and in the 2026-12-22
 * audit those won 45.5% of graded legs against 55.7% predicted (n = 143, 95%
 * 37-54%), under the 54.25% break-even. The Scanner still lists them; they
 * just can't trigger a recommendation.
 */
export function isPlayableLeg(edge: Pick<CrossSportPrizePicksEdge, "source" | "lineGroups">): boolean {
  if (edge.source === "HALF_LINES") return edge.lineGroups >= RELIABLE_MIN_GROUPS;
  return edge.source === "EXACT_LINE";
}

/**
 * Choose the cleanest 6-Flex or 5-Flex slip for a venue (PrizePicks or Underdog)
 * from today's cross-sport pool, automatically stripping same-team negative
 * correlation traps when possible, and decide PLAY vs PASS.
 */
export function evaluateAutoScoutSlip(input: {
  venue?: PickemVenue;
  candidates: CrossSportPrizePicksEdge[];
  bankroll: number;
  maxStake: number;
  minEv?: number;
}): AutoScoutRecommendation {
  const venue: PickemVenue = input.venue ?? "prizepicks";
  const payoutTable = venue === "underdog" ? UNDERDOG_FLEX_PAYOUTS : PRIZEPICKS_FLEX_PAYOUTS;
  const minEv = input.minEv ?? AUTO_SCOUT_MIN_SLIP_EV;
  const candidates = input.candidates.filter(isPlayableLeg);
  const heldBackLegs = input.candidates.length - candidates.length;
  const heldBackNote = heldBackLegs > 0 ? `; ${heldBackLegs} leg(s) without 3 books at the line held back` : "";

  // Try 6-Flex and 5-Flex and keep the higher-EV clean slip.
  const evaluateSize = (size: 5 | 6): { sel: BestFlexSlipSelection; notes: FlexCorrelationNote[] } => {
    let pool = [...candidates];
    let sel = selectBestFlexSlip(pool, size, { payoutTable });
    let notes = detectFlexCorrelationWarnings(sel.selected);

    // If a negative-correlation pair appears, drop the weaker leg of the pair once and re-select.
    for (let attempt = 0; attempt < 3; attempt++) {
      const neg = notes.find((n) => n.kind === "negative");
      if (!neg) break;
      const legA = sel.selected.find((e) => e.playerName === neg.legA);
      const legB = sel.selected.find((e) => e.playerName === neg.legB);
      if (!legA || !legB) break;
      const drop = legA.prob <= legB.prob ? legA : legB;
      const filtered = pool.filter((e) => e.propId !== drop.propId);
      if (filtered.length < size) break;
      pool = filtered;
      sel = selectBestFlexSlip(pool, size, { payoutTable });
      notes = detectFlexCorrelationWarnings(sel.selected);
    }
    return { sel, notes };
  };

  const five = evaluateSize(5);
  const six = candidates.length >= 6 ? evaluateSize(6) : null;

  const pickBest = (): { sel: BestFlexSlipSelection; notes: FlexCorrelationNote[] } => {
    const sixClean =
      six != null &&
      six.sel.ready &&
      six.sel.economics != null &&
      six.sel.economics.ev >= minEv &&
      !six.notes.some((n) => n.kind === "negative");
    const fiveClean =
      five.sel.ready &&
      five.sel.economics != null &&
      five.sel.economics.ev >= minEv &&
      !five.notes.some((n) => n.kind === "negative");

    if (sixClean) {
      if (!fiveClean || six!.sel.economics!.ev >= five.sel.economics!.ev) {
        return six!;
      }
    }
    return five;
  };

  const { sel, notes } = pickBest();
  const ev = sel.economics?.ev ?? -1;
  const hasNegativeCorr = notes.some((n) => n.kind === "negative");

  const fingerprint =
    `${venue}|` +
    sel.selected
      .map((e) => `${e.propId}:${e.direction}:${e.prizePicksLine}`)
      .sort()
      .join("|");

  if (!sel.ready || !sel.economics) {
    return {
      venue,
      action: "PASS",
      reason: `Only ${sel.selected.length} qualifying leg(s) (need 5+ across 2+ teams)${heldBackNote}`,
      selection: sel,
      correlationNotes: notes,
      stake: 0,
      fingerprint,
      heldBackLegs,
    };
  }

  if (ev < minEv) {
    return {
      venue,
      action: "PASS",
      reason: `Best ${sel.selected.length}-Flex EV is ${(ev * 100).toFixed(1)}% (below +${(minEv * 100).toFixed(0)}% minimum bar)${heldBackNote}`,
      selection: sel,
      correlationNotes: notes,
      stake: 0,
      fingerprint,
      heldBackLegs,
    };
  }

  if (hasNegativeCorr) {
    return {
      venue,
      action: "PASS",
      reason: `Best ${sel.selected.length}-Flex still has an unavoidable same-team negative correlation`,
      selection: sel,
      correlationNotes: notes,
      stake: 0,
      fingerprint,
      heldBackLegs,
    };
  }

  const stake = computeCappedStake({
    bankroll: input.bankroll,
    quarterKellyFraction: sel.economics.quarterKellyFraction,
    ev,
    maxStake: input.maxStake,
    minEv,
  });

  if (stake <= 0) {
    return {
      venue,
      action: "PASS",
      reason:
        input.bankroll >= MIN_ENTRY
          ? "Quarter-Kelly stake is $0"
          : `Bankroll is ${formatDollars(input.bankroll)}, so there is nothing to stake. If you have deposited since, update the starting bankroll in Settings`,
      selection: sel,
      correlationNotes: notes,
      stake: 0,
      fingerprint,
      heldBackLegs,
    };
  }

  return {
    venue,
    action: "PLAY",
    reason: `${venue === "underdog" ? "Underdog" : "PrizePicks"} ${sel.selected.length}-Flex +${(ev * 100).toFixed(1)}% EV (recommended $${stake.toFixed(2)})`,
    selection: sel,
    correlationNotes: notes,
    stake,
    fingerprint,
    heldBackLegs,
  };
}

/** PLAY alerts a day unless ALERT_MAX_PER_DAY says otherwise. */
export const DEFAULT_MAX_ALERTS_PER_DAY = 2;

const legIds = (fingerprint: string) => fingerprint.split("|").slice(1).map((leg) => leg.split(":")[0]);

/**
 * Why a PLAY slip should not be sent given the slips already sent today, or
 * null to send it (pure). Slips sharing most of their legs win and lose
 * together, so a second one is a bigger stake on the first rather than a new
 * bet: on 2026-12-21 two alerts shared five legs of six. A leg counts as sent
 * whatever the venue, line or side, since it rides on the same player's stat.
 */
export function alertBlockReason(fingerprint: string, sentToday: readonly string[], maxPerDay = DEFAULT_MAX_ALERTS_PER_DAY): string | null {
  const legs = legIds(fingerprint);
  const sent = new Set(sentToday.flatMap(legIds));
  const repeated = legs.filter((id) => sent.has(id)).length;
  if (repeated * 2 > legs.length) return `${repeated} of ${legs.length} legs already alerted today`;
  if (sentToday.length >= maxPerDay) return `daily limit of ${maxPerDay} alert(s) reached`;
  return null;
}

/** Format a clean, tap-ready alert message for Pixel push (ntfy) and email. */
export function formatAutoScoutAlert(input: {
  rec: AutoScoutRecommendation;
  shockNotes?: string[];
  appUrl?: string;
}): { title: string; body: string } {
  const { rec } = input;
  const econ = rec.selection.economics!;
  const legsCount = rec.selection.selected.length;
  const evPct = (econ.ev * 100).toFixed(1);
  const venueName = rec.venue === "underdog" ? "Underdog" : "PrizePicks";
  const venueHeader =
    rec.venue === "underdog"
      ? `UNDERDOG ${legsCount}-PICK FLEX INSURED (Recommended: $${rec.stake.toFixed(2)})`
      : `PRIZEPICKS ${legsCount}-PICK FLEX (Recommended: $${rec.stake.toFixed(2)})`;
  const title = `PropEdge ${venueName} ${legsCount}-Flex +${evPct}% EV — Stake $${rec.stake.toFixed(2)}`;

  const lines: string[] = [
    venueHeader,
    `EV: +${evPct}% | Any Cash: ${(econ.pAnyCash * 100).toFixed(0)}% | Sweep: ${(econ.pFullHit * 100).toFixed(1)}%`,
    "",
  ];

  rec.selection.selected.forEach((leg, i) => {
    const dir =
      rec.venue === "underdog"
        ? leg.direction === "OVER"
          ? "OVER (Higher)"
          : "UNDER (Lower)"
        : leg.direction === "OVER"
          ? "OVER (More)"
          : "UNDER (Less)";
    const prob = (leg.prob * 100).toFixed(1);
    const tag = leg.source === "EXACT_LINE" ? "exact" : leg.source === "HALF_LINES" ? "half-lines" : "curve";
    lines.push(
      `${i + 1}. ${leg.playerName} (${leg.sport}) — ${dir} ${leg.prizePicksLine} ${leg.propType} [${prob}%, ${tag}]`,
    );
  });

  const positives = rec.correlationNotes.filter((n) => n.kind === "positive");
  if (positives.length > 0) {
    lines.push("");
    for (const p of positives) lines.push(`Stack bonus: ${p.reason}`);
  }

  if (input.shockNotes && input.shockNotes.length > 0) {
    lines.push("");
    lines.push("NBA Star-Out Shock:");
    for (const s of input.shockNotes.slice(0, 3)) lines.push(`- ${s}`);
  }

  lines.push("");
  if (rec.venue === "underdog") {
    lines.push("Before submitting on Underdog: confirm all legs are standard 1.0x (full 25x 6-Flex / 10x 5-Flex payout).");
  } else {
    lines.push("Before submitting on PrizePicks: confirm standard lines (no Goblins) & full multiplier.");
  }
  if (input.appUrl) lines.push(`Open PropEdge: ${input.appUrl}`);

  return { title, body: lines.join("\n") };
}

/** Format a quiet 1-line PASS summary sent once right after Auto-Scout fetches a wave. */
export function formatAutoScoutPassSummary(input: {
  fetchedSports: string[];
  fetchNotes: string[];
  rec: AutoScoutRecommendation;
  underdogRec?: AutoScoutRecommendation | null;
  totalScannedProps: number;
}): { title: string; body: string } {
  const sportLabel = input.fetchedSports.join(" + ") || "Slate";
  const topPp = input.rec.selection.candidates.slice(0, 2);
  const topUd = input.underdogRec?.selection.candidates.slice(0, 2) ?? [];
  const fmtLeg = (e: CrossSportPrizePicksEdge) => {
    const dir = e.direction === "OVER" ? "OVER" : "UNDER";
    return `${e.playerName} ${dir} ${e.prizePicksLine} ${e.propType} (${(e.prob * 100).toFixed(1)}%)`;
  };
  const ppLine =
    topPp.length > 0
      ? `PrizePicks top: ${topPp.map(fmtLeg).join(", ")}`
      : input.rec.heldBackLegs > 0
        ? "PrizePicks: no leg the books priced clears 54.25% break-even."
        : "PrizePicks: 0 legs above 54.25% break-even.";
  const udLine =
    topUd.length > 0
      ? `Underdog top: ${topUd.map(fmtLeg).join(", ")}`
      : (input.underdogRec?.heldBackLegs ?? 0) > 0
        ? "Underdog: no leg the books priced clears 53.82% break-even."
        : "Underdog: 0 legs above 53.82% break-even.";

  return {
    title: `PropEdge Auto-Scout: PASS (${sportLabel})`,
    body: [
      `${input.fetchNotes.join(" · ") || `Scanned ${input.totalScannedProps} props`}`,
      `PrizePicks: ${input.rec.reason}`,
      ...(input.underdogRec ? [`Underdog: ${input.underdogRec.reason}`] : []),
      ppLine,
      ...(input.underdogRec ? [udLine] : []),
    ].join("\n"),
  };
}
