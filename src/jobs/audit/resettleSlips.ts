/**
 * Re-settle every slip under the current rules (src/lib/settlement.ts) and
 * print what would change. Slips marked legacy_unresolved are skipped — they
 * wait for a receipt. Settlement writes values, never increments, so running
 * this twice changes nothing the second time.
 * Dry run by default; --apply writes. Run `npm run db:backup` first.
 */
import { prisma } from "@/lib/db/client";
import { LEGACY_UNRESOLVED } from "@/lib/ledger";
import { recalcParlay } from "@/lib/settle";
import { settleParlay, settlementWrites } from "@/lib/settlement";
import type { SettlementStatus } from "@/types";

async function main() {
  const apply = process.argv.includes("--apply");
  console.log(`database: ${process.env.DATABASE_URL}  mode: ${apply ? "APPLY" : "dry run"}`);
  const slips = await prisma.parlay.findMany({
    where: { OR: [{ ledgerStatus: null }, { ledgerStatus: { not: LEGACY_UNRESOLVED } }] },
    include: { legs: { include: { pick: { select: { playerProp: { select: { playerTeamId: true } } } } } } },
  });
  let changed = 0;
  for (const p of slips) {
    if (p.legs.length === 0) continue;
    const r = settleParlay(
      p.stake,
      p.payoutMultiplier,
      p.legs.map((l) => ({ status: l.status as SettlementStatus, team: l.submittedTeam ?? l.pick.playerProp.playerTeamId })),
      { confirmedPayout: p.confirmedPayout },
    );
    const w = settlementWrites(r).parlay;
    const differs = w.status !== p.status || w.actualPayout !== p.actualPayout || w.profitLoss !== p.profitLoss || w.settlementRule !== p.settlementRule;
    if (!differs) continue;
    changed++;
    console.log(`${p.date} ${p.name}: ${p.status}/${p.actualPayout}/${p.profitLoss}/${p.settlementRule} -> ${w.status}/${w.actualPayout}/${w.profitLoss}/${w.settlementRule}`);
    if (apply) await recalcParlay(p.id);
  }
  console.log(`${changed} of ${slips.length} slips ${apply ? "re-settled" : "would change"}`);
  await prisma.$disconnect();
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
