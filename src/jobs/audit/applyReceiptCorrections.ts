/**
 * Apply the receipt decisions of 2026-11-30 to the three entries the user
 * confirmed from Underdog receipts. Each change is guarded by the value it
 * expects to find, recorded in the slip's auditJson, and never deletes data:
 *   - 2026-11-15 Moreau/Herbert: multiplier 29.5 -> 24.75 (receipt), 29.5 kept in
 *     the audit trail; the typed leg payouts (7.85, 2.98) copied onto the legs and
 *     labelled user_entered_unverified — the prop rows are not touched.
 *   - 2026-10-25 Hill/Dillon: 3.5x confirmed; Dillon's void reason stored as
 *     "unknown" (the receipt shows only the orange-minus icon). The note
 *     "Refunded by Underdog: Dillon inactive (DNP)…" is kept as written.
 *   - 2026-11-29 Restrepo/Montgomery: 3.08x confirmed.
 * Dry run by default; --apply writes. Run `npm run db:backup` first.
 */
import { prisma } from "@/lib/db/client";

const NOV15 = "cmwi2lo630pjqy9658mc7fuf5";
const NOV15_LEGS = ["cmwi2lo630pjsy965osqg6fcu", "cmwi2lo630pjty965gfcacyis"]; // Herbert, Moreau
const OCT25 = "cmvo0087x0c3wy965xepvd911";
const OCT25_DILLON_LEG = "cmvo0087x0c3yy965xli7ap2h";
const NOV29 = "cmx20jug60431y9dtyf4jus3w";
const SOURCE = "user-supplied Underdog receipt, confirmed 2026-11-30";

type Audit = { at: string; field: string; from: unknown; to: unknown; source: string };
const appendAudit = (json: string | null, rows: Audit[]) => JSON.stringify([...(json ? (JSON.parse(json) as Audit[]) : []), ...rows]);

async function main() {
  const apply = process.argv.includes("--apply");
  const at = new Date().toISOString();
  console.log(`database: ${process.env.DATABASE_URL}  mode: ${apply ? "APPLY" : "dry run"}`);
  const writes: (() => Promise<unknown>)[] = [];

  // 2026-11-15
  const nov15 = await prisma.parlay.findUniqueOrThrow({ where: { id: NOV15 } });
  if (nov15.multiplierProvenance === "receipt_verified") console.log("11-15: already applied");
  else if (nov15.payoutMultiplier !== 29.5 || nov15.stake !== 3) throw new Error(`11-15: expected 29.5x at $3, found ${nov15.payoutMultiplier}x at $${nov15.stake}; not touching it`);
  else {
    const projected = Math.round(nov15.stake * 24.75 * 100) / 100;
    console.log(`11-15: payoutMultiplier 29.5 -> 24.75, projectedPayout ${nov15.projectedPayout} -> ${projected}, provenance receipt_verified`);
    writes.push(() =>
      prisma.parlay.update({
        where: { id: NOV15 },
        data: {
          payoutMultiplier: 24.75,
          projectedPayout: projected,
          multiplierProvenance: "receipt_verified",
          auditJson: appendAudit(nov15.auditJson, [
            { at, field: "payoutMultiplier", from: 29.5, to: 24.75, source: SOURCE },
            { at, field: "projectedPayout", from: nov15.projectedPayout, to: projected, source: SOURCE },
          ]),
        },
      }),
    );
    const legs = await prisma.parlayLeg.findMany({ where: { id: { in: NOV15_LEGS } }, include: { pick: { include: { playerProp: true } } } });
    for (const l of legs) {
      const typed = l.pick.playerProp.underdogPickMultiplier;
      console.log(`11-15 leg ${l.pick.playerProp.playerName}: submittedModifier ${typed} (user_entered_unverified)`);
      writes.push(() =>
        prisma.parlayLeg.update({ where: { id: l.id }, data: { submittedModifier: typed, submittedModifierProvenance: "user_entered_unverified" } }),
      );
    }
  }

  // 2026-10-25
  const oct25 = await prisma.parlay.findUniqueOrThrow({ where: { id: OCT25 } });
  if (oct25.multiplierProvenance === "receipt_verified") console.log("10-25: already applied");
  else if (oct25.payoutMultiplier !== 3.5 || oct25.stake !== 3 || oct25.status !== "void") throw new Error("10-25: stored terms differ from the receipt; not touching it");
  else {
    console.log("10-25: 3.5x receipt_verified; Dillon leg voidReason unknown");
    writes.push(() =>
      prisma.parlay.update({
        where: { id: OCT25 },
        data: { multiplierProvenance: "receipt_verified", auditJson: appendAudit(oct25.auditJson, [{ at, field: "multiplierProvenance", from: null, to: "receipt_verified", source: SOURCE }]) },
      }),
      () => prisma.parlayLeg.update({ where: { id: OCT25_DILLON_LEG }, data: { voidReason: "unknown" } }),
    );
  }

  // 2026-11-29
  const nov29 = await prisma.parlay.findUniqueOrThrow({ where: { id: NOV29 } });
  if (nov29.multiplierProvenance === "receipt_verified") console.log("11-29: already applied");
  else if (nov29.payoutMultiplier !== 3.08 || nov29.stake !== 3) throw new Error("11-29: stored terms differ from the receipt; not touching it");
  else {
    console.log("11-29: 3.08x receipt_verified");
    writes.push(() =>
      prisma.parlay.update({
        where: { id: NOV29 },
        data: { multiplierProvenance: "receipt_verified", auditJson: appendAudit(nov29.auditJson, [{ at, field: "multiplierProvenance", from: null, to: "receipt_verified", source: SOURCE }]) },
      }),
    );
  }

  if (apply) {
    for (const w of writes) await w();
    console.log(`applied ${writes.length} writes`);
  } else console.log(`${writes.length} writes pending`);
  await prisma.$disconnect();
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
