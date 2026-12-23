import "server-only";
import { prisma } from "@/lib/db/client";
import type { ConsensusModel } from "@/lib/analysis/marketConsensus";
import { consensusOf, parseSnapshot } from "@/lib/marketSnapshot";

/** A prop a Taco could be on, with the books' view of it so any discounted line can be priced. */
export interface TacoProp {
  label: string;
  booksLine: number;
  model: ConsensusModel;
}

/** Upcoming props with a reliable, fresh consensus. Reads the database only; costs no credits. */
export async function getTacoProps(now = new Date()): Promise<TacoProp[]> {
  const rows = await prisma.playerProp.findMany({
    where: { isDemo: false, status: "pending", gameStartTime: { gt: now }, marketDataJson: { not: null } },
    select: { playerName: true, propType: true, marketDataJson: true },
    orderBy: [{ playerName: "asc" }, { propType: "asc" }],
  });
  const byLabel = new Map<string, TacoProp>();
  for (const r of rows) {
    const label = `${r.playerName} ${r.propType}`;
    const model = consensusOf(parseSnapshot(r.marketDataJson), { asOf: now });
    if (model?.reliable && !byLabel.has(label)) byLabel.set(label, { label, booksLine: model.referenceLine, model });
  }
  return [...byLabel.values()];
}
