import { toCsv } from "@/lib/csv";
import { can, getCurrentUser } from "@/server/auth/session";
import { EXPORTS, exportRows, type ExportKind } from "@/server/services/exports";

/** CSV download. Permission is checked here on the server, not just by hiding the link. */
export async function GET(_req: Request, ctx: RouteContext<"/api/export/[kind]">) {
  const { kind } = await ctx.params;
  const user = await getCurrentUser();
  if (!user) return new Response("Please sign in.", { status: 401 });
  if (user.mustChangePassword) return new Response("Please change your temporary password first.", { status: 403 });
  if (!can(user, "data.export")) return new Response("You don't have permission to export data.", { status: 403 });
  if (!(kind in EXPORTS)) return new Response("Unknown export.", { status: 404 });
  const { headers, rows } = await exportRows(user, kind as ExportKind);
  const date = new Date().toISOString().slice(0, 10);
  return new Response(toCsv(headers, rows), {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="kit-${kind}-${date}.csv"`,
      "Cache-Control": "no-store",
    },
  });
}
