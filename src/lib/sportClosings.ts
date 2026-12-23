import "server-only";
import { prisma } from "@/lib/db/client";
import { recordPickClosings } from "@/lib/captureLines";
import { saveQuotes } from "@/lib/oddsStore";
import { cacheGet, cacheSet } from "@/lib/providerCache";
import { hasKey } from "@/lib/providers/config";
import { fetchSportsGameOddsProps } from "@/lib/providers/live/sportsGameOdds";
import { CAPTURE_WINDOW } from "@/lib/nfl/autoCapture";
import { teamsMatch } from "@/lib/utils/teamName";

/**
 * Closing lines for NBA and NHL, from SportsGameOdds only: free (one of 2,500
 * monthly objects a game), and never the paid Odds API. Every quote is stored,
 * so Scanner legs that never became picks can be measured against the close
 * too, and any pending pick in the game gets its closing probability. NFL
 * closings stay with runAutoCapture.
 *
 * Only games 5-25 minutes from starting are asked for. Once one starts, the
 * feed's prices turn into in-play prices, which are not a closing line.
 */
export const CLOSING_SPORTS = ["NBA", "NHL"] as const;

const DONE_KEY = "closings:nba-nhl:done";
const MIN = 60_000;

export async function runSportClosings(source: string, now = new Date()): Promise<string> {
  const log = (msg: string) => `[${now.toISOString()}] ${source} nba-nhl-closings: ${msg}`;
  if (!hasKey("SPORTSGAMEODDS_API_KEY")) return log("skip — no SPORTSGAMEODDS_API_KEY");

  const props = await prisma.playerProp.findMany({
    where: {
      sport: { in: [...CLOSING_SPORTS] },
      isDemo: false,
      gameStartTime: { gte: new Date(now.getTime() + CAPTURE_WINDOW.fromMinutes * MIN), lte: new Date(now.getTime() + CAPTURE_WINDOW.toMinutes * MIN) },
    },
    select: { sport: true, team: true, opponent: true, gameStartTime: true },
    distinct: ["sport", "team", "opponent", "gameStartTime"],
  });
  const keyOf = (g: (typeof props)[number]) => `${g.sport}:${g.opponent}@${g.team}:${g.gameStartTime!.toISOString()}`;
  const done = new Set((await cacheGet<string[]>(DONE_KEY))?.value ?? []);
  const due = props.filter((g) => !done.has(keyOf(g)));
  if (due.length === 0) return log("skip — no game about to start");

  let quotes = 0;
  let picks = 0;
  const captured = new Set<string>();
  const errors: string[] = [];
  for (const sport of CLOSING_SPORTS) {
    const games = due.filter((g) => g.sport === sport);
    if (games.length === 0) continue;
    const starts = games.map((g) => g.gameStartTime!.getTime());
    const isDue = (home: string, away: string) => games.find((g) => teamsMatch(home, g.team) && teamsMatch(away, g.opponent));
    const res = await fetchSportsGameOddsProps(process.env.SPORTSGAMEODDS_API_KEY!, sport, {
      maxEvents: 50,
      // The two feeds can disagree on a start by a few minutes.
      startsAfter: new Date(Math.min(...starts) - 10 * MIN).toISOString(),
      startsBefore: new Date(Math.max(...starts) + 10 * MIN).toISOString(),
      eventFilter: (e) => isDue(e.home_team, e.away_team) != null,
    });
    if (!res.status.ok) {
      errors.push(`${sport}: ${res.status.error}`);
      continue;
    }
    quotes += await saveQuotes(res.quotes, now, "closing");
    for (const e of res.pricedEvents) captured.add(keyOf(isDue(e.home, e.away)!));

    const pending = await prisma.pick.findMany({
      where: { status: "pending", isDemo: false, closingProb: null, playerProp: { sport, gameStartTime: { in: games.map((g) => g.gameStartTime!) } } },
      include: { playerProp: true },
    });
    picks += await recordPickClosings(pending, res.props);
  }

  // A game that came back empty is asked for again on the next pass, if it is still in the window.
  if (captured.size > 0) await cacheSet(DONE_KEY, [...[...done].slice(-50), ...captured]);
  return log(
    `stored ${quotes} quote(s) for ${captured.size} of ${due.length} game(s), ${picks} pick(s) closed` + (errors.length ? `; FAILED ${errors.join("; ")}` : ""),
  );
}
