import "server-only";
import { prisma } from "@/lib/db/client";
import { cacheGet, cacheSet, releaseLock, tryAcquireLock } from "@/lib/providerCache";
import { fetchLeagueInjuries } from "@/lib/providers/live/espnInjuries";
import { teamsMatch } from "@/lib/utils/teamName";
import { getNbaSlate } from "./schedule";
import { todayNbaSlate } from "./slate";

const LOCK_KEY = "lock:nba:injury-watch";
const LOCK_TTL_MS = 5 * 60_000;
const absentKey = (eventId: string) => `nba:injury:absent:${eventId}`;

/**
 * Free (0 Odds API credits) NBA injury-status watcher.
 * Polls ESPN's public NBA injury report for tonight's upcoming games (Eastern
 * slate date) and logs status transitions into `InjuryStatusChange`. Uses a
 * 2-poll absence confirmation before marking a player "cleared" so transient
 * ESPN feed hiccups never cause false `cleared -> out` HOT alerts.
 */
export async function runNbaInjuryWatch(
  source: "launchd" | "app" | "manual",
  now = new Date(),
): Promise<string> {
  const stamp = now.toISOString();
  const log = (msg: string) => `[${stamp}] ${source} nba-injury-watch: ${msg}`;

  if (!(await tryAcquireLock(LOCK_KEY, source, LOCK_TTL_MS))) {
    return log("skip — already running");
  }

  try {
    const today = todayNbaSlate(now);
    const games = (await getNbaSlate(today)).filter(
      (g) => !g.completed && Date.parse(g.tipoffISO) > now.getTime() - 5 * 60_000,
    );
    if (games.length === 0) return log("skip — no upcoming NBA games today");

    const injuries = await fetchLeagueInjuries("basketball", "nba", { forceRefresh: true });
    if (injuries.length === 0) return log("skip — ESPN returned empty NBA injury feed");

    let changes = 0;
    let toOut = 0;
    const hotNames: string[] = [];

    for (const game of games) {
      const relevant = injuries.filter(
        (i) => teamsMatch(i.teamName, game.away.name) || teamsMatch(i.teamName, game.home.name),
      );
      if (relevant.length === 0) continue;

      const existing = await prisma.injuryStatusChange.findMany({
        where: { eventId: game.eventId },
        orderBy: { detectedAt: "asc" },
        select: { team: true, playerName: true, toStatus: true },
      });
      const previous = new Map<string, string>();
      for (const r of existing) previous.set(`${r.team}|${r.playerName}`, r.toStatus);

      const absentLastCheck = new Set((await cacheGet<string[]>(absentKey(game.eventId)))?.value ?? []);
      const missingThisCheck: string[] = [];

      const newRows: {
        detectedAt: Date;
        eventId: string;
        kickoff: Date;
        team: string;
        playerName: string;
        position: string | null;
        fromStatus: string | null;
        toStatus: string;
        rawStatus: string | null;
      }[] = [];

      const seenNow = new Set<string>();
      for (const inj of relevant) {
        const key = `${inj.teamName}|${inj.playerName}`;
        seenNow.add(key);
        const prev = previous.get(key) ?? null;
        if (prev === inj.status) continue;
        newRows.push({
          detectedAt: now,
          eventId: game.eventId,
          kickoff: new Date(game.tipoffISO),
          team: inj.teamName,
          playerName: inj.playerName,
          position: inj.position ?? null,
          fromStatus: prev,
          toStatus: inj.status,
          rawStatus: inj.rawStatus ?? inj.detail,
        });
        if (inj.status === "out" || inj.status === "doubtful") {
          toOut++;
          if (prev != null && prev !== "out" && prev !== "doubtful" && prev !== "cleared") {
            hotNames.push(`${inj.playerName} (${prev} -> ${inj.status})`);
          }
        }
      }

      // 2-poll strike before logging "cleared": a single missing poll is remembered
      // in cache; only a second consecutive absence marks the player cleared.
      for (const [key, prevStatus] of previous.entries()) {
        if (prevStatus === "cleared" || seenNow.has(key)) continue;
        missingThisCheck.push(key);
        if (!absentLastCheck.has(key)) continue;
        const [team, playerName] = key.split("|");
        newRows.push({
          detectedAt: now,
          eventId: game.eventId,
          kickoff: new Date(game.tipoffISO),
          team,
          playerName,
          position: null,
          fromStatus: prevStatus,
          toStatus: "cleared",
          rawStatus: "Cleared from ESPN injury report (2 consecutive checks)",
        });
      }

      await cacheSet(absentKey(game.eventId), missingThisCheck);

      if (newRows.length > 0) {
        await prisma.injuryStatusChange.createMany({ data: newRows });
        changes += newRows.length;
      }
    }

    if (changes === 0) return log(`skip — no changes across ${games.length} NBA game(s)`);
    const hotSuffix = hotNames.length > 0 ? ` [DOWNGRADED: ${hotNames.join(", ")}]` : "";
    return log(`${changes} NBA status change(s) across ${games.length} game(s), ${toOut} to Out/Doubtful${hotSuffix}`);
  } finally {
    await releaseLock(LOCK_KEY);
  }
}
