/**
 * Minimal forward-only SQL migrator.
 * Usage: npm run db:migrate   (uses DATABASE_URL)
 * Each file in db/migrations runs once, inside a transaction, in name order.
 */
import "dotenv/config";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import postgres from "postgres";
import { databaseConnection } from "../src/lib/db-url";

/**
 * The hosted pooler refuses new clients while the running app is using them all.
 * That clears within seconds, so wait for a turn (up to a minute) instead of failing the build.
 */
async function waitForConnection(sql: postgres.Sql) {
  for (let attempt = 1; ; attempt++) {
    try {
      await sql`SELECT 1`;
      return;
    } catch (e) {
      // 57014: the pooler can hand over a connection where someone else's stuck query has just been
      // cancelled, and we get their "statement timeout" (23/12/2026). SELECT 1 itself never takes that long.
      const busy = String((e as Error).message).includes("EMAXCONNSESSION") || (e as { code?: string }).code === "57014";
      if (attempt >= 13 || !busy) throw e;
      console.log("database busy, trying again in 5 seconds");
      await new Promise((r) => setTimeout(r, 5000));
    }
  }
}

export async function migrate(url: string, log = true) {
  const { url: address, ...pooling } = databaseConnection(url);
  const sql = postgres(address, { ...pooling, max: 1, onnotice: () => {} });
  try {
    await waitForConnection(sql);
    await sql`CREATE TABLE IF NOT EXISTS schema_migrations (name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())`;
    const done = new Set((await sql<{ name: string }[]>`SELECT name FROM schema_migrations`).map((r) => r.name));
    const dir = join(process.cwd(), "db", "migrations");
    const files = readdirSync(dir).filter((f) => f.endsWith(".sql")).sort();
    for (const f of files) {
      if (done.has(f)) continue;
      const body = readFileSync(join(dir, f), "utf8");
      await sql.begin(async (tx) => {
        await tx.unsafe(body);
        await tx`INSERT INTO schema_migrations (name) VALUES (${f})`;
      });
      if (log) console.log(`applied ${f}`);
    }
    if (log) console.log("migrations up to date");
  } finally {
    await sql.end();
  }
}

if (process.argv[1]?.endsWith("migrate.ts")) {
  const url = process.env.DATABASE_URL;
  if (!url) {
    console.error("DATABASE_URL is not set");
    process.exit(1);
  }
  migrate(url).catch((e) => {
    console.error(e);
    process.exit(1);
  });
}
