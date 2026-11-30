import { execFileSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

/**
 * A fresh SQLite database in a temp directory with every migration applied —
 * for tests that need real queries. Sets DATABASE_URL, so call it before
 * importing anything that creates the Prisma client. It refuses to point at
 * the real database.
 */
export function createIsolatedDb(): string {
  const dir = mkdtempSync(path.join(tmpdir(), "propedge-test-"));
  const file = path.join(dir, "test.db");
  if (/prisma[\\/]dev\.db/.test(file)) throw new Error("refusing to test against the real database");
  const url = `file:${file}`;
  execFileSync("npx", ["prisma", "migrate", "deploy"], {
    env: { ...process.env, DATABASE_URL: url },
    stdio: "pipe",
  });
  process.env.DATABASE_URL = url;
  return file;
}
