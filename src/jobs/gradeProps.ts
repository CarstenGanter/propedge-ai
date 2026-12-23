/**
 * Grade every finished NBA and NHL prop still pending, from free ESPN box
 * scores (gradeSportProps). Back up first when writing:
 *
 *   npm run grade:props -- --dry-run    # count what would be graded, write nothing
 *   npm run db:backup && npm run grade:props
 */
import { prisma } from "@/lib/db/client";
import { gradeLine, gradeSportProps } from "@/lib/gradeSportProps";

const dryRun = process.argv.includes("--dry-run");

gradeSportProps({ dryRun })
  .then((s) => {
    console.log(`${dryRun ? "DRY RUN, nothing written: " : ""}${gradeLine(s)}`);
    for (const g of s.skippedGames) console.log(`  skipped ${g}`);
  })
  .catch((e) => {
    console.error("grade:props FAILED:", e);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
