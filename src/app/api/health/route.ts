import { sql } from "@/server/db";

/** Liveness + database check for uptime monitors and deploy health checks. */
export async function GET() {
  try {
    await sql`SELECT 1`;
    return Response.json({ ok: true });
  } catch {
    return Response.json({ ok: false }, { status: 503 });
  }
}
