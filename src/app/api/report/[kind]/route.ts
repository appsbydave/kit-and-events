import { toCsv } from "@/lib/csv";
import { can, getCurrentUser } from "@/server/auth/session";
import { audit } from "@/server/services/reservations";
import { sql } from "@/server/db";
import { REPORTS, runReport, type ReportKind } from "@/server/services/reports";

/** A report as CSV. Needs both reports.view and data.export, checked here on the server. */
export async function GET(req: Request, ctx: RouteContext<"/api/report/[kind]">) {
  const { kind } = await ctx.params;
  const user = await getCurrentUser();
  if (!user) return new Response("Please sign in.", { status: 401 });
  if (user.mustChangePassword) return new Response("Please change your temporary password first.", { status: 403 });
  if (!can(user, "reports.view") || !can(user, "data.export")) return new Response("You don't have permission to download reports.", { status: 403 });
  if (!(kind in REPORTS)) return new Response("Unknown report.", { status: 404 });
  const url = new URL(req.url);
  const report = await runReport(user, kind as ReportKind, { from: url.searchParams.get("from"), to: url.searchParams.get("to") });
  await audit(sql, user, "export", null, `report.${kind}`, `Downloaded ${REPORTS[kind as ReportKind].title} report (${report.rows.length} rows)`);
  const date = new Date().toISOString().slice(0, 10);
  return new Response(toCsv(report.columns.map((c) => c.label), report.rows.map((r) => report.columns.map((c) => r[c.key]))), {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="kit-report-${kind}-${date}.csv"`,
      "Cache-Control": "no-store",
    },
  });
}
