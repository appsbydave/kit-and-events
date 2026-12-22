import postgres from "postgres";

/**
 * Single shared connection pool. All stock-changing work goes through
 * `sql.begin(...)` transactions in src/server/services/*.
 */
declare global {
  var __kitSql: postgres.Sql | undefined;
}

/**
 * The address the running app uses. Supabase's pooler has two modes on the same host:
 * session mode (port 5432) gives each client its own server connection for as long as it is
 * open, and allows only 15 clients on our plan; transaction mode (port 6543) only lends a server
 * connection for one statement or transaction, so many app instances can share it.
 * Serverless instances are frozen between requests, so they can't reliably close idle
 * connections; in session mode those frozen connections filled the pooler twice on 22/12/2026.
 *
 * So the app uses transaction mode for a Supabase pooler address, unless DATABASE_POOL_MODE=session.
 * Migrations keep using DATABASE_URL as given (session mode). Transaction mode is safe here:
 * search_path comes from the kit_app role's own settings, nothing uses SET, LISTEN or temporary
 * tables, advisory locks are transaction-scoped, and stock changes run inside sql.begin().
 * It needs prepared statements off, which postgres.js handles with `prepare: false`.
 */
export function runtimeDatabase(url: string, mode = process.env.DATABASE_POOL_MODE) {
  const u = new URL(url);
  const pooler = u.hostname.endsWith(".pooler.supabase.com");
  if (mode === "session" || !pooler) return { url, transactionMode: mode === "transaction" };
  if (u.port === "" || u.port === "5432") u.port = "6543";
  return { url: u.toString(), transactionMode: true };
}

export const poolMode = () => (process.env.DATABASE_URL ? (runtimeDatabase(process.env.DATABASE_URL).transactionMode ? "transaction" : "session") : "none");

function createClient() {
  const given = process.env.DATABASE_URL;
  if (!given) throw new Error("DATABASE_URL is not set. See .env.example.");
  const { url, transactionMode } = runtimeDatabase(given);
  return postgres(url, {
    // Transaction-mode poolers can't keep prepared statements between transactions.
    prepare: !transactionMode,
    max: Number(process.env.DATABASE_POOL_SIZE ?? 10),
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
