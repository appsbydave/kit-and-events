import { toCsv } from "@/lib/csv";
import { can, getCurrentUser } from "@/server/auth/session";
import { IMPORT_KINDS, templateCsvRows, type ImportKind } from "@/server/services/imports";

/** Blank import template with one example row. */
export async function GET(_req: Request, ctx: RouteContext<"/api/import-template/[kind]">) {
  const { kind } = await ctx.params;
  const user = await getCurrentUser();
  if (!user || !can(user, "data.import")) return new Response("You don't have permission to import data.", { status: 403 });
  if (!(IMPORT_KINDS as readonly string[]).includes(kind)) return new Response("Unknown template.", { status: 404 });
  const { headers, example } = templateCsvRows(kind as ImportKind);
  return new Response(toCsv(headers, [example]), {
    headers: { "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": `attachment; filename="import-template-${kind}.csv"` },
  });
}
