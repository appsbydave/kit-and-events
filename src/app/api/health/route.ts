import { poolMode, sql } from "@/server/db";

/** Liveness + database check for uptime monitors and deploy health checks. */
export async function GET() {
  try {
    // Reads a real table, so this also proves the schema search path works on the pooler in use.
    await sql`SELECT 1 FROM organisations LIMIT 1`;
    return Response.json({ ok: true, pool: poolMode() });
  } catch {
    return Response.json({ ok: false, pool: poolMode() }, { status: 503 });
  }
}
