/**
 * How to reach the database.
 *
 * Supabase's shared pooler has two modes on one host. Session mode (port 5432) ties
 * up a database connection for as long as a client stays connected, and only allows
 * 15 clients. Paused serverless instances keep theirs, so a few of them lock everyone
 * else out (EMAXCONNSESSION, 22/12/2026). Transaction mode (port 6543) only uses a
 * connection while a query or transaction runs, which is what serverless hosts need,
 * so a session mode address is switched to it. It doesn't support prepared statements.
 *
 * It also hangs when a second query is sent on a connection before the first is answered
 * (Supavisor before 2.10; it stopped any page needing more queries at once than there are
 * connections, 23/12/2026). `max_pipeline: 1` makes queries wait for a free connection
 * instead. Inside a transaction there is only one connection and that setting doesn't
 * apply, so await each query before the next: no Promise.all on a transaction.
 *
 * Because of this, don't rely on anything that outlives a transaction: session-level
 * SET or advisory locks, LISTEN, or temporary tables outside a transaction.
 */
export function databaseConnection(raw: string): { url: string; prepare: boolean; max_pipeline: number } {
  const url = raw.replace(/(\.pooler\.supabase\.com)(?::5432)?(?=[/?]|$)/, "$1:6543");
  const pooled = /:6543(?=[/?]|$)/.test(url) || process.env.DATABASE_PREPARE === "false";
  return { url, prepare: !pooled, max_pipeline: pooled ? 1 : 100 };
}
