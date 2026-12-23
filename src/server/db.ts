import postgres from "postgres";
import { databaseConnection } from "@/lib/db-url";

/**
 * Single shared connection pool. All stock-changing work goes through
 * `sql.begin(...)` transactions in src/server/services/*.
 */
declare global {
  var __kitSql: postgres.Sql | undefined;
}

function createClient() {
  const raw = process.env.DATABASE_URL;
  if (!raw) throw new Error("DATABASE_URL is not set. See .env.example.");
  const { url, ...pooling } = databaseConnection(raw);
  return postgres(url, {
    ...pooling,
    // If the database never answers, show an error instead of a page that loads for ever.
    query_timeout: 30,
    // Small on purpose: two busy instances holding 10 each would use up every client the pooler allows (see below).
    max: Number(process.env.DATABASE_POOL_SIZE ?? 4),
    // Serverless instances can sit idle for a long time and each holds its own pool. Supabase's
    // session-mode pooler only allows a fixed number of clients (15 on our plan), so an idle
    // connection must be given back quickly or old instances starve new ones (EMAXCONNSESSION,
    // 22/12/2026). Reconnecting costs a few milliseconds.
    idle_timeout: Number(process.env.DATABASE_IDLE_TIMEOUT ?? 15),
    max_lifetime: 60 * 10,
    connect_timeout: 10,
    // numeric -> JS number. Quantities are bounded (numeric(12,3)) so this is safe.
    types: {
      numeric: {
        to: 1700,
        from: [1700],
        serialize: (x: number) => String(x),
        parse: (x: string) => Number(x),
      },
    },
    transform: { undefined: null },
    onnotice: () => {},
  });
}

export const sql: postgres.Sql = globalThis.__kitSql ?? createClient();
if (process.env.NODE_ENV !== "production") globalThis.__kitSql = sql;

export type Sql = postgres.Sql | postgres.TransactionSql;
