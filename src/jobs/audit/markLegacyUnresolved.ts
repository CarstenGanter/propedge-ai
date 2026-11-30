/**
 * Mark the entries the 2026-11-30 audit could not verify as legacy_unresolved:
 * kept intact, left out of real-money P/L and ROI until a receipt settles them.
 * The rows are named one by one (from the audit queries); nothing is inferred.
 *   - 2026-07-05 / 07-10 / 07-18 real MLB slips still "pending" with every leg settled
 *   - slips with no legs: 2026-07-19 (real) and two simulated 2026-09-10 slips
 *   - six 2026-09-10 real singles with no pick attached, still pending
 * Dry run by default; --apply writes. Run `npm run db:backup` first.
 */
import { prisma } from "@/lib/db/client";
import { LEGACY_UNRESOLVED } from "@/lib/ledger";

export const LEGACY_PARLAY_IDS = [
  "cmr818pr500w4y9tmqoueg1u1", // 2026-07-05 MLB, pending, legs 3/3 hit
  "cmrf2jt6j01pdy9tmsdsy313w", // 2026-07-10 MLB, pending, a leg missed
  "cmrqn9pe202bvy9tmscroatfb", // 2026-07-18 MLB, pending, a leg missed
  "cmrry70k80305y9tmmi48vmp4", // 2026-07-19, no legs, void
  "cmtvvagxg009ly9bahuy2dhnx", // 2026-09-10 simulated, no legs, void
  "cmtvvar4u009qy9ba27bsqihi", // 2026-09-10 simulated, no legs, void
];
export const LEGACY_SINGLE_ENTRY_IDS = [
  "cmtvv9y6b009gy9bah4tftp2i",
  "cmtvv9yzh009iy9bafc47buk3",
  "cmtvv9zv9009ky9ba3g0df711",
  "cmtvvnbzn000by95gk9ao5say",
  "cmtvvnbzp000ny95g1idui4yn",
  "cmtvvnbzr000zy95g84efh375",
];

async function main() {
  const apply = process.argv.includes("--apply");
  console.log(`database: ${process.env.DATABASE_URL}  mode: ${apply ? "APPLY" : "dry run"}`);
  const parlays = await prisma.parlay.findMany({ where: { id: { in: LEGACY_PARLAY_IDS } } });
  const entries = await prisma.bankrollEntry.findMany({
    where: { OR: [{ parlayId: { in: LEGACY_PARLAY_IDS } }, { id: { in: LEGACY_SINGLE_ENTRY_IDS }, pickId: null }] },
  });
  for (const p of parlays) console.log(`parlay ${p.date} ${p.status} real=${p.placedReal} ledgerStatus ${p.ledgerStatus} -> ${LEGACY_UNRESOLVED}`);
  for (const e of entries) console.log(`entry  ${e.date} ${e.entryType} ${e.status} $${e.stake} real=${e.placedReal} ledgerStatus ${e.ledgerStatus} -> ${LEGACY_UNRESOLVED}`);
  console.log(`${parlays.length} of ${LEGACY_PARLAY_IDS.length} slips, ${entries.length} bankroll rows found`);
  if (apply) {
    await prisma.$transaction([
      prisma.parlay.updateMany({ where: { id: { in: LEGACY_PARLAY_IDS } }, data: { ledgerStatus: LEGACY_UNRESOLVED } }),
      prisma.bankrollEntry.updateMany({ where: { id: { in: entries.map((e) => e.id) } }, data: { ledgerStatus: LEGACY_UNRESOLVED } }),
    ]);
    console.log("applied");
  }
  await prisma.$disconnect();
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
