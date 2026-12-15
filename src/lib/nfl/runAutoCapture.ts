import "server-only";
import { prisma } from "@/lib/db/client";
import { captureClosingLines } from "@/lib/captureLines";
import { cacheGet, cacheSet, releaseLock, tryAcquireLock } from "@/lib/providerCache";
import { teamsMatch } from "@/lib/utils/teamName";
import { pricedAt } from "@/lib/analysis/marketConsensus";
import { consensusOf, parseSnapshot } from "@/lib/marketSnapshot";
import { playedLine } from "@/lib/settlement";
import { toNflSlateDate } from "./slate";
import { decideCapture, type UncapturedGame } from "./autoCapture";

const LOCK_KEY = "lock:closing-capture";
const LOCK_TTL_MS = 10 * 60_000;
const attemptedKey = (date: string) => `capture:attempted:${date}`;

/** Games on the slate that still hold a priceable pick with no closing line, from the picks themselves. */
async function uncapturedGames(date: string): Promise<UncapturedGame[]> {
  const picks = await prisma.pick.findMany({
    where: {
      date,
      status: "pending",
      isDemo: false,
      closingProb: null,
      playerProp: { sport: "NFL", source: { in: ["The Odds API", "SportsGameOdds"] } },
    },
    select: {
      placedReal: true,
      createdAt: true,
      playerProp: {
        select: { gameId: true, gameStartTime: true, team: true, opponent: true, line: true, underdogLine: true, marketDataJson: true },
      },
    },
  });
  const byGame = new Map<string, UncapturedGame>();
  for (const { placedReal, createdAt, playerProp: p } of picks) {
    // A pick with no kickoff time cannot be placed in the window; skipping it
    // costs a closing line, while guessing could cost credits.
    if (!p.gameStartTime) continue;
    // Skip unbet picks whose played line sits beyond every line the books posted
    // (extrapolated alternate lines cannot produce a real closing line and waste credits).
    const consensus = consensusOf(parseSnapshot(p.marketDataJson));
    if (!placedReal && consensus && !pricedAt(consensus, playedLine(p.line, p.underdogLine))) continue;
    const gameId = p.gameId ?? `${p.team}|${p.opponent}`;
    const createdISO = createdAt.toISOString();
    const g = byGame.get(gameId);
    if (g) {
      g.picks++;
      if (!g.oldestPickAt || createdISO < g.oldestPickAt) g.oldestPickAt = createdISO;
    }
    // Odds API props store the home side as `team`.
    else byGame.set(gameId, { gameId, kickoffISO: p.gameStartTime.toISOString(), home: p.team, away: p.opponent, picks: 1, oldestPickAt: createdISO });
  }
  return [...byGame.values()];
}

/**
 * One pass of the automatic closing-line capture, shared by the launchd job
 * (runs even with the app closed) and the in-app scheduler (runs while the dev
 * server is up). Everything before the capture is a local database read, so a
 * run with nothing due costs nothing.
 *
 * Credits are spent only on games that are 20-60 minutes from kickoff AND still
 * hold an uncaptured pick, each game at most once per slate. The decision is
 * re-made under a lock so the two schedulers can never both pay for a game.
 *
 * Returns a one-line summary for the caller to log.
 */
export async function runAutoCapture(source: "launchd" | "app" | "manual", now = new Date()): Promise<string> {
  const stamp = now.toISOString();
  const date = toNflSlateDate(stamp);
  const log = (msg: string) => `[${stamp}] ${source} ${date}: ${msg}`;

  const attemptedNow = async () => new Set((await cacheGet<string[]>(attemptedKey(date)))?.value ?? []);

  const first = decideCapture(await uncapturedGames(date), await attemptedNow(), now);
  if (first.action === "skip") return log(`skip — ${first.reason}`);

  if (!(await tryAcquireLock(LOCK_KEY, source, LOCK_TTL_MS))) {
    return log("skip — another capture is already running");
  }
  try {
    // Re-decide under the lock: the other scheduler may have just finished.
    const attempted = await attemptedNow();
    const decision = decideCapture(await uncapturedGames(date), attempted, now);
    if (decision.action === "skip") return log(`skip — ${decision.reason}`);
    const due = decision.games;

    const r = await captureClosingLines({
      date,
      includeProps: true,
      includeTeamPicks: false,
      onlyUncaptured: true,
      sports: ["NFL"],
      eventFilter: (e) =>
        due.some(
          (g) =>
            (teamsMatch(e.home_team, g.home) && teamsMatch(e.away_team, g.away)) ||
            (teamsMatch(e.home_team, g.away) && teamsMatch(e.away_team, g.home)),
        ),
    });
    if (!r.ok) return log(`FAILED — ${r.error}`);

    // Record only the games a paid request actually returned odds for. On
    // 2026-10-04 a request for MIA @ MIN came back empty (no credits spent),
    // yet the game was marked attempted up front, so the next run refused to
    // retry it and its closing lines were lost. A game the books simply pulled
    // props from still counts as priced, so it is never bought twice.
    const priced = due.filter((g) =>
      (r.pricedGames ?? []).some(
        (e) =>
          (teamsMatch(e.home, g.home) && teamsMatch(e.away, g.away)) ||
          (teamsMatch(e.home, g.away) && teamsMatch(e.away, g.home)),
      ),
    );
    if (priced.length > 0) await cacheSet(attemptedKey(date), [...attempted, ...priced.map((g) => g.gameId)]);
    if (priced.length < due.length) {
      return log(
        `no odds returned for ${due.length - priced.length} of ${due.length} game(s)` +
          (r.error ? ` (${r.error})` : "") +
          ` — will retry next run. Captured ${r.propPicksUpdated} pick(s).`,
      );
    }
    const wanted = due.reduce((n, g) => n + g.picks, 0);
    return log(
      `captured ${r.propPicksUpdated} of ${wanted} pick(s) across ${due.length} game(s)` +
        (r.propPicksUpdated < wanted ? " (the rest had no matching book line — not retried)" : "") +
        (r.error ? ` Fetch errors: ${r.error}.` : "") +
        `. Credits remaining: ${r.creditsRemaining ?? "unknown"}`,
    );
  } finally {
    await releaseLock(LOCK_KEY);
  }
}
