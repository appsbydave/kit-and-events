import postgres from "postgres";

/**
 * Single shared connection pool. All stock-changing work goes through
 * `sql.begin(...)` transactions in src/server/services/*.
 */
declare global {
  var __kitSql: postgres.Sql | undefined;
}

function createClient() {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL is not set. See .env.example.");
  return postgres(url, {
    max: Number(process.env.DATABASE_POOL_SIZE ?? 10),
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
