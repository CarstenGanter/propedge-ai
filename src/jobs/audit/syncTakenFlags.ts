/**
 * Recompute Pick.placedReal for every pick from its real entries (real slips and
 * real singles), repairing flags set by simulated slips before 2026-11-30.
 * Dry run by default; pass --apply to write. Run `npm run db:backup` first.
 */
import { prisma } from "@/lib/db/client";
import { isTaken } from "@/lib/takenFlags";

async function main() {
  const apply = process.argv.includes("--apply");
  console.log(`database: ${process.env.DATABASE_URL}  mode: ${apply ? "APPLY" : "dry run"}`);
  const picks = await prisma.pick.findMany({
    select: {
      id: true, date: true, placedReal: true,
      playerProp: { select: { sport: true, playerName: true, propType: true } },
      parlayLegs: { select: { parlay: { select: { placedReal: true } } } },
      bankrollEntries: { where: { entryType: "single", placedReal: true }, select: { id: true } },
    },
  });
  const changes = picks
    .map((p) => ({
      p,
      next: isTaken({ realParlayLegs: p.parlayLegs.filter((l) => l.parlay.placedReal).length, realSingles: p.bankrollEntries.length }),
    }))
    .filter(({ p, next }) => next !== p.placedReal);
  for (const { p, next } of changes) {
    console.log(`${p.date} ${p.playerProp.sport} ${p.playerProp.playerName} ${p.playerProp.propType}: placedReal ${p.placedReal} -> ${next}`);
  }
  console.log(`${changes.length} of ${picks.length} picks would change`);
  if (apply) {
    for (const { p, next } of changes) await prisma.pick.update({ where: { id: p.id }, data: { placedReal: next } });
    console.log("applied");
  }
  await prisma.$disconnect();
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
