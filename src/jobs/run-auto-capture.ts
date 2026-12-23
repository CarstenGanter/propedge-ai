/**
 * Scheduled closing-line capture, run by launchd every 15 minutes on game days
 * (see scripts/install-auto-capture.sh) so it works even with the app closed.
 * It also settles finished picks, grades the other finished NBA/NHL props,
 * logs injury-report status changes (all free, ESPN), and backs the database
 * up once a day. The logic lives in runAutoCapture, runAutoSettle,
 * gradeSportProps and runInjuryWatch; the in-app scheduler shares all but the
 * grading and backup.
 *
 *   npm run capture:auto
 */
import { prisma } from "@/lib/db/client";
import { runAutoCapture } from "@/lib/nfl/runAutoCapture";
import { runAutoSettle } from "@/lib/runAutoSettle";
import { runInjuryWatch } from "@/lib/nfl/injuryWatch";
import { runNbaInjuryWatch } from "@/lib/nba/injuryWatch";
import { runNewsFetches } from "@/lib/nfl/newsFetch";
import { runAutoScout } from "@/lib/runAutoScout";
import { runGradeSportProps } from "@/lib/gradeSportProps";
import { runSportClosings } from "@/lib/sportClosings";
import { runSteps } from "@/lib/schedulerSteps";
import { backupIfDue } from "@/lib/db/backup";

// Capture first: it is time-critical (20-60 min before kickoff); settling can wait.
// Each step runs on its own, so a failure in one never skips the others.
runSteps([
  ["capture", () => runAutoCapture("launchd")],
  ["nba-nhl-closings", () => runSportClosings("launchd")],
  ["auto-scout", async () => (await runAutoScout("launchd")).line],
  ["settle", () => runAutoSettle("launchd")],
  ["grade-props", () => runGradeSportProps("launchd")],
  ["injury-watch", () => runInjuryWatch("launchd")],
  ["nba-injury-watch", () => runNbaInjuryWatch("launchd")],
  ["news-fetch", () => runNewsFetches("launchd")],
  ["backup", async () => backupIfDue()],
])
  .then((results) => {
    for (const r of results) (r.ok ? console.log : console.error)(r.line);
    if (results.some((r) => !r.ok)) process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
