import type {
  BestFlexSlipSelection,
  CrossSportPrizePicksEdge,
  FlexCorrelationNote,
} from "@/lib/prizePicksFlexBuilder";
import { detectFlexCorrelationWarnings, selectBestFlexSlip } from "@/lib/prizePicksFlexBuilder";

/**
 * Pure Auto-Scout planner:
 *  - Groups today's upcoming games into kickoff/tipoff waves
 *  - Triggers an automatic slate fetch ONLY 25–65 min before a wave starts
 *    (when inactives/injury news are out, with plenty of time to tap Submit)
 *  - Never double-fetches the same wave
 *  - Filters negative-correlation same-team pairs before recommending a slip
 *  - Computes Quarter-Kelly stake capped at the user's hard max ($5 default)
 *  - Produces a clean, tap-ready message for Pixel push / email
 */

export const AUTO_SCOUT_MIN_LEAD_MIN = 25;
export const AUTO_SCOUT_MAX_LEAD_MIN = 65;
export const AUTO_SCOUT_MIN_SLIP_EV = 0.03; // Require at least +3% net Flex EV before pinging

export interface UpcomingGameWindow {
  sport: "NFL" | "NBA";
  eventId: string;
  label: string;
  commenceMs: number;
}

export interface ScoutWaveDecision {
  sport: "NFL" | "NBA";
  /** Stable dedup key per sport + date + kickoff wave bucket (e.g. "NFL:2026-12-20:18"). */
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
  sport: "NFL" | "NBA";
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

  // Group games starting within 75 minutes of the earliest upcoming game as one "wave"
  // (e.g. NFL 12:00 PM wave vs 3:05/3:25 PM wave vs 7:20 PM SNF; NBA afternoon vs evening).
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
 * Returns $0 when EV is below the minimum bar (`minEv`).
 */
export function computeCappedStake(input: {
  bankroll: number;
  quarterKellyFraction: number;
  ev: number;
  maxStake: number;
  minEv?: number;
}): number {
  const minEv = input.minEv ?? AUTO_SCOUT_MIN_SLIP_EV;
  if (!(input.ev >= minEv) || !(input.quarterKellyFraction > 0)) return 0;
  const maxStake = Math.max(1, input.maxStake);
  // If real bankroll has dipped below $20, still size gently off at least a $25 floor
  // while strictly obeying `maxStake` (e.g. $5 cap).
  const effectiveBankroll = Math.max(25, input.bankroll);
  const raw = effectiveBankroll * input.quarterKellyFraction;
  const clamped = Math.min(maxStake, Math.max(1, raw));
  // Round to nearest $0.50 for clean PrizePicks / Underdog entry sizing.
  return Math.round(clamped * 2) / 2;
}

export interface AutoScoutRecommendation {
  action: "PLAY" | "PASS";
  reason: string;
  selection: BestFlexSlipSelection;
  correlationNotes: FlexCorrelationNote[];
  stake: number;
  /** Stable fingerprint so Auto-Scout never pings the exact same slip twice. */
  fingerprint: string;
}

/**
 * Choose the cleanest 6-Flex or 5-Flex slip from today's cross-sport pool,
 * automatically stripping same-team negative-correlation traps when possible,
 * and decide PLAY vs PASS.
 */
export function evaluateAutoScoutSlip(input: {
  candidates: CrossSportPrizePicksEdge[];
  bankroll: number;
  maxStake: number;
  minEv?: number;
}): AutoScoutRecommendation {
  const minEv = input.minEv ?? AUTO_SCOUT_MIN_SLIP_EV;

  // Try 6-Flex and 5-Flex and keep the higher-EV clean slip.
  const evaluateSize = (size: 5 | 6): { sel: BestFlexSlipSelection; notes: FlexCorrelationNote[] } => {
    let pool = [...input.candidates];
    let sel = selectBestFlexSlip(pool, size);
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
      sel = selectBestFlexSlip(pool, size);
      notes = detectFlexCorrelationWarnings(sel.selected);
    }
    return { sel, notes };
  };

  const five = evaluateSize(5);
  const six = input.candidates.length >= 6 ? evaluateSize(6) : null;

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

  const fingerprint = sel.selected
    .map((e) => `${e.propId}:${e.direction}:${e.prizePicksLine}`)
    .sort()
    .join("|");

  if (!sel.ready || !sel.economics) {
    return {
      action: "PASS",
      reason: `Only ${sel.selected.length} qualifying leg(s) (need 5+ across 2+ teams)`,
      selection: sel,
      correlationNotes: notes,
      stake: 0,
      fingerprint,
    };
  }

  if (ev < minEv) {
    return {
      action: "PASS",
      reason: `Best ${sel.selected.length}-Flex EV is ${(ev * 100).toFixed(1)}% (below +${(minEv * 100).toFixed(0)}% minimum bar)`,
      selection: sel,
      correlationNotes: notes,
      stake: 0,
      fingerprint,
    };
  }

  if (hasNegativeCorr) {
    return {
      action: "PASS",
      reason: `Best ${sel.selected.length}-Flex still has an unavoidable same-team negative correlation`,
      selection: sel,
      correlationNotes: notes,
      stake: 0,
      fingerprint,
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
      action: "PASS",
      reason: `Quarter-Kelly stake is $0`,
      selection: sel,
      correlationNotes: notes,
      stake: 0,
      fingerprint,
    };
  }

  return {
    action: "PLAY",
    reason: `${sel.selected.length}-Flex +${(ev * 100).toFixed(1)}% EV (recommended $${stake.toFixed(2)})`,
    selection: sel,
    correlationNotes: notes,
    stake,
    fingerprint,
  };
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
  const title = `PropEdge ${legsCount}-Flex +${evPct}% EV — Stake $${rec.stake.toFixed(2)}`;

  const lines: string[] = [
    `PRIZEPICKS ${legsCount}-PICK FLEX (Recommended: $${rec.stake.toFixed(2)})`,
    `EV: +${evPct}% | Any Cash: ${(econ.pAnyCash * 100).toFixed(0)}% | Sweep: ${(econ.pFullHit * 100).toFixed(1)}%`,
    "",
  ];

  rec.selection.selected.forEach((leg, i) => {
    const dir = leg.direction === "OVER" ? "MORE" : "LESS";
    const prob = (leg.prob * 100).toFixed(1);
    const tag = leg.source === "EXACT_LINE" ? "exact" : "curve";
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
  lines.push("Before submitting: confirm standard lines (no Goblins) & full multiplier.");
  if (input.appUrl) lines.push(`Open PropEdge: ${input.appUrl}`);

  return { title, body: lines.join("\n") };
}

/** Format a quiet 1-line PASS summary sent once right after Auto-Scout fetches a wave. */
export function formatAutoScoutPassSummary(input: {
  fetchedSports: string[];
  fetchNotes: string[];
  rec: AutoScoutRecommendation;
  totalScannedProps: number;
}): { title: string; body: string } {
  const sportLabel = input.fetchedSports.join(" + ") || "Slate";
  const top = input.rec.selection.candidates.slice(0, 3);
  const topLine =
    top.length > 0
      ? `Top edges: ${top.map((e) => `${e.playerName} ${e.propType} (${(e.prob * 100).toFixed(1)}%)`).join(", ")}`
      : "No props cleared the +EV bar.";

  return {
    title: `PropEdge Auto-Scout: PASS (${sportLabel})`,
    body: [
      `${input.fetchNotes.join(" · ") || `Scanned ${input.totalScannedProps} props`}`,
      `Verdict: PASS — ${input.rec.reason}`,
      topLine,
    ].join("\n"),
  };
}
