/**
 * Run PropEdge Auto-Scout on demand:
 *
 *   npm run scout:auto                 # real run (checks schedule waves, fetches if due, alerts if +EV)
 *   npm run scout:auto -- --dry-run    # inspect schedule windows & current pool with 0 credits spent
 *   npm run scout:test-alert           # send a sample test notification to your Pixel / Email / Mac
 */
import { prisma } from "@/lib/db/client";
import { runAutoScout } from "@/lib/runAutoScout";
import { sendAlert } from "@/lib/alerts/notify";

const args = new Set(process.argv.slice(2));

async function main() {
  if (args.has("--test-alert")) {
    const report = await sendAlert({
      title: "PropEdge Auto-Scout Connected!",
      body: [
        "Your Pixel + Mac alerts are live.",
        "Max stake cap: $" + (process.env.ALERT_MAX_STAKE || "5"),
        "Auto-Scout checks NFL & NBA schedules every 15 min, fetches ~45 min before kickoff/tipoff, passes silently when nothing is +EV, and pings you here only when a clean +EV slip is ready.",
      ].join("\n"),
      priority: 4,
      tags: ["white_check_mark", "moneybag"],
    });
    console.log("Test alert results:", report);
    if (!report.sentAny) process.exitCode = 1;
    return;
  }

  const dryRun = args.has("--dry-run");
  const res = await runAutoScout("cli", { dryRun });
  console.log(res.line);
  if (res.fetchNotes.length > 0) console.log("Fetch notes:", res.fetchNotes.join(" | "));
  if (res.recommendation && dryRun) {
    console.log(
      "PrizePicks pool:",
      res.recommendation.action,
      res.recommendation.reason,
      `(${res.recommendation.selection.candidates.length} candidate edges)`,
    );
  }
  if (res.underdogRecommendation && dryRun) {
    console.log(
      "Underdog pool:",
      res.underdogRecommendation.action,
      res.underdogRecommendation.reason,
      `(${res.underdogRecommendation.selection.candidates.length} candidate edges)`,
    );
  }
}

main()
  .catch((err) => {
    console.error("[auto-scout] fatal:", err);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
