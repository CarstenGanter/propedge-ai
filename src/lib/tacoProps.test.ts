import { afterAll, describe, expect, it, vi } from "vitest";
import { createIsolatedDb } from "@/test/isolatedDb";
import { buildConsensus } from "@/lib/analysis/marketConsensus";

vi.mock("server-only", () => ({}));

// A fresh migrated SQLite file, never prisma/dev.db.
createIsolatedDb();
const { prisma } = await import("@/lib/db/client");
const { getTacoProps } = await import("./tacoProps");

const NOW = new Date("2026-12-29T18:00:00Z");
const snapshot = (books: string[], fetchedAt: string) => {
  const { model, quotes } = buildConsensus("Points", books.map((book) => ({ book, line: 19.5, over: -110, under: -110, lastUpdate: fetchedAt })));
  return JSON.stringify({ consensus: model, quotes, fetchedAt });
};
const add = (playerName: string, over: { books?: string[]; fetchedAt?: string; start?: string } = {}) =>
  prisma.playerProp.create({
    data: {
      date: "2026-12-29", sport: "NBA", league: "NBA", playerName, team: "A", opponent: "B", propType: "Points", line: 19.5, direction: "OVER", source: "test",
      gameStartTime: new Date(over.start ?? "2026-12-30T00:00:00Z"),
      marketDataJson: snapshot(over.books ?? ["fanduel", "draftkings", "betmgm"], over.fetchedAt ?? "2026-12-29T17:00:00Z"),
    },
  });

describe("getTacoProps", () => {
  afterAll(async () => prisma.$disconnect());

  it("offers only upcoming props with a fresh, reliable consensus", async () => {
    await add("Fresh Player");
    await add("Old Odds", { fetchedAt: "2026-12-29T06:00:00Z" });
    await add("One Book", { books: ["fanduel"] });
    await add("Already Playing", { start: "2026-12-29T17:30:00Z" });
    expect((await getTacoProps(NOW)).map((p) => [p.label, p.booksLine])).toEqual([["Fresh Player Points", 19.5]]);
  });
});
