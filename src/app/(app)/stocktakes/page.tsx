import Link from "next/link";
import { ActionForm, Field } from "@/components/ActionForm";
import { Badge, Empty, PageHeader, Panel } from "@/components/ui";
import { fmtDateTime } from "@/lib/format";
import { pageUser } from "@/server/auth/page";
import { can } from "@/server/auth/session";
import { sql } from "@/server/db";
import { listCategories } from "@/server/services/catalogue";
import { listLocations } from "@/server/services/locations";
import { startStocktakeAction } from "./actions";
import { ST_LABEL, ST_TONE } from "./labels";

export const metadata = { title: "Stocktakes" };

export default async function StocktakesPage() {
  const user = await pageUser("catalogue.view");
  const [rows, locations, cats] = await Promise.all([
    sql`SELECT s.id, s.reference, s.status, s.started_at, location_breadcrumb(s.location_id) AS crumb, c.name AS category, u.display_name AS starter,
          (SELECT count(*) FROM stocktake_lines l WHERE l.stocktake_id = s.id) AS lines,
          (SELECT count(*) FROM stocktake_lines l WHERE l.stocktake_id = s.id AND l.counted IS NOT NULL AND l.counted <> l.expected) AS differences
        FROM stocktakes s LEFT JOIN categories c ON c.id = s.category_id JOIN users u ON u.id = s.started_by
        WHERE s.organisation_id = ${user.organisationId} ORDER BY s.started_at DESC LIMIT 100`,
    listLocations(user),
    listCategories(user),
  ]);
  return (
    <>
      <PageHeader title="Stocktakes" subtitle="Count what's on the shelves. Counts never change stock by themselves: differences are checked and reconciled with a note." />
      <div className="grid gap-5 lg:grid-cols-[2fr_1fr] items-start">
        <Panel title="Stocktakes">
          {rows.length ? (
            <div className="overflow-x-auto -m-4"><table className="tbl">
              <thead><tr><th>Stocktake</th><th>Where</th><th>Status</th><th className="num">Lines</th><th className="num">Differences</th></tr></thead>
              <tbody>{rows.map((s) => (
                <tr key={s.id}><td><Link href={`/stocktakes/${s.id}`} className="font-mono underline">{s.reference}</Link><div className="text-xs text-muted">{fmtDateTime(s.started_at)} · {s.starter}</div></td>
                  <td className="text-sm">{s.crumb}{s.category && <div className="text-xs text-muted">Category: {s.category}</div>}</td>
                  <td><Badge tone={ST_TONE[s.status]}>{ST_LABEL[s.status]}</Badge></td><td className="num">{Number(s.lines)}</td><td className="num">{Number(s.differences)}</td></tr>
              ))}</tbody>
            </table></div>
          ) : <Empty>No stocktakes yet.</Empty>}
        </Panel>
        {can(user, "stocktake.count") && (
          <Panel title="Start a stocktake" className="no-print">
            <ActionForm action={startStocktakeAction} submitLabel="Start counting" className="grid gap-3">
              <Field label="Where (includes everything inside it)" name="locationId">
                <select id="locationId" name="locationId" required className="input"><option value="">Choose…</option>{locations.map((l) => <option key={l.id} value={l.id}>{l.crumb}</option>)}</select></Field>
              <Field label="Only this category (optional)" name="categoryId">
                <select id="categoryId" name="categoryId" className="input"><option value="">All equipment</option>{cats.map((c) => <option key={c.id} value={c.id}>{c.label}</option>)}</select></Field>
              <Field label="Notes" name="notes"><input id="notes" name="notes" className="input" /></Field>
            </ActionForm>
          </Panel>
        )}
      </div>
    </>
  );
}
