import "server-only";
import { prisma } from "@/lib/db/client";
import { cacheGet, cacheSet } from "@/lib/providerCache";
import { boxStatFor, fetchEventBox, findEvent, type EventBox } from "@/lib/providers/live/espn";
import { playedLine, settleProp } from "@/lib/settlement";
import { teamsMatch } from "@/lib/utils/teamName";
import { toNflSlateDate } from "@/lib/nfl/slate";
import { addDaysToSlate } from "@/lib/utils/dates";
import type { Direction } from "@/types";
import { dueForSettlement } from "./settleSchedule";

/**
 * Grade every stored NBA and NHL prop from free ESPN box scores, not only the
 * ones that became picks: the Scanner's scorecard counts all of them, and
 * nearly all sat ungraded (2,535 past NBA and 84 NHL props on 2026-12-22).
 * One request a game. NFL props are graded for research elsewhere
 * (nfl/gradeProps.ts), and a prop with a pending pick is left to runAutoSettle,
 * which also settles the pick's slip.
 *
 * Nothing is graded unless ESPN marks the game completed and lists the prop's
 * two teams. A player missing from the box score stays ungraded.
 */
export const GRADED_SPORTS = ["NBA", "NHL"] as const;

/** The scheduler looks this far back; `npm run grade:props` has no limit. */
export const AUTO_GRADE_DAYS = 4;

const CONCURRENT_GAMES = 4;
const DONE_KEY = "grade:props:done";

export interface GradeSummary {
  games: number;
  /** Games not graded, with the reason. */
  skippedGames: string[];
  hit: number;
  miss: number;
  push: number;
  void: number;
  /** Props in graded games left pending, by reason. */
  ungraded: Record<string, number>;
}

export async function gradeSportProps(opts: { now?: Date; days?: number; dryRun?: boolean } = {}): Promise<GradeSummary> {
  const now = opts.now ?? new Date();
  const today = toNflSlateDate(now.toISOString());
  const props = await prisma.playerProp.findMany({
    where: {
      sport: { in: [...GRADED_SPORTS] },
      status: "pending",
      actualResult: null,
      isDemo: false,
      picks: { none: { status: "pending" } },
      ...(opts.days != null ? { date: { gte: addDaysToSlate(today, -opts.days) } } : {}),
    },
    select: {
      id: true, date: true, sport: true, league: true, team: true, opponent: true, gameId: true, gameStartTime: true,
      playerName: true, propType: true, line: true, underdogLine: true, direction: true,
    },
  });

  type Prop = (typeof props)[number];
  const games = new Map<string, Prop[]>();
  for (const p of props) {
    if (!dueForSettlement(p.gameStartTime?.toISOString() ?? null, p.date, today, now)) continue;
    const key = p.gameId ? `${p.sport}:${p.gameId}` : `${p.sport}:${p.date}:${p.team}:${p.opponent}`;
    games.set(key, [...(games.get(key) ?? []), p]);
  }

  // A graded game keeps its absent players' props pending; don't ask ESPN about it again every pass.
  const done = new Set(opts.days != null ? (await cacheGet<string[]>(DONE_KEY))?.value : []);
  const todo = [...games].filter(([key]) => !done.has(key));
  const summary: GradeSummary = { games: 0, skippedGames: [], hit: 0, miss: 0, push: 0, void: 0, ungraded: {} };

  const gradeGame = async ([key, rows]: [string, Prop[]]) => {
    const { sport, league, date, team, opponent } = rows[0];
    const skip = (why: string) => void summary.skippedGames.push(`${date} ${sport} ${opponent} @ ${team}: ${why}`);
    const eventId = rows[0].gameId ?? (await findEvent(sport, date.replace(/-/g, ""), team, opponent, league))?.eventId;
    if (!eventId) return skip("no ESPN game found");
    const box = await fetchEventBox(sport, eventId, league);
    if (!box) return skip("ESPN box score unavailable");
    if (!box.completed) return skip("not final");
    if (!isGameOf(box, team, opponent)) return skip(`ESPN event ${eventId} is ${box.teams.join(" / ")}`);
    if (box.groups.length === 0) return skip("no player stats in the box score");

    const updates = [];
    for (const p of rows) {
      const stat = boxStatFor(p.sport, box.groups, p.playerName, p.propType, p.league);
      if (stat.kind !== "stat" && stat.kind !== "dnp") {
        summary.ungraded[stat.kind] = (summary.ungraded[stat.kind] ?? 0) + 1;
        continue;
      }
      const actualResult = stat.kind === "stat" ? stat.value : null;
      const status = stat.kind === "stat" ? settleProp(playedLine(p.line, p.underdogLine), p.direction as Direction, stat.value) : "void";
      summary[status as "hit" | "miss" | "push" | "void"]++;
      // Guarded again at write time: a pick may have been made or settled since the read.
      updates.push(
        prisma.playerProp.updateMany({
          where: { id: p.id, status: "pending", actualResult: null, picks: { none: { status: "pending" } } },
          data: { status, actualResult },
        }),
      );
    }
    if (!opts.dryRun && updates.length) await prisma.$transaction(updates);
    summary.games++;
    done.add(key);
  };

  for (let i = 0; i < todo.length; i += CONCURRENT_GAMES) await Promise.all(todo.slice(i, i + CONCURRENT_GAMES).map(gradeGame));

  // Only games still holding pending props need remembering, so the list prunes itself.
  if (!opts.dryRun && opts.days != null && todo.length) await cacheSet(DONE_KEY, [...done].filter((k) => games.has(k)));
  return summary;
}

function isGameOf(box: EventBox, team: string, opponent: string): boolean {
  return [team, opponent].every((name) => box.teams.some((t) => teamsMatch(t, name)));
}

export function gradeLine(s: GradeSummary): string {
  if (s.games === 0 && s.skippedGames.length === 0) return "skip — no finished NBA/NHL games to grade";
  const left = Object.entries(s.ungraded).map(([why, n]) => `${n} ${why}`).join(", ");
  return (
    `graded ${s.hit + s.miss + s.push + s.void} prop(s) in ${s.games} game(s): ${s.hit} hit, ${s.miss} miss, ${s.push} push, ${s.void} void` +
    (left ? `; left ungraded: ${left}` : "") +
    (s.skippedGames.length ? `; ${s.skippedGames.length} game(s) skipped` : "")
  );
}

/** Scheduler step: recent games only, one log line. */
export async function runGradeSportProps(source: string, now = new Date()): Promise<string> {
  return `[${now.toISOString()}] ${source} grade-props: ${gradeLine(await gradeSportProps({ now, days: AUTO_GRADE_DAYS }))}`;
}
