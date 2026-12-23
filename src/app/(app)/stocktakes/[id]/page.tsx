import Link from "next/link";
import { notFound } from "next/navigation";
import { ActionForm, Field } from "@/components/ActionForm";
import { PrintButton } from "@/components/PrintButton";
import { Badge, Empty, PageHeader, Panel, STATE_LABEL } from "@/components/ui";
import { fmtDateTime, fmtQty } from "@/lib/format";
import { pageUser } from "@/server/auth/page";
import { can } from "@/server/auth/session";
import { sql } from "@/server/db";
import { addFoundAction, cancelStocktakeAction, reconcileAction, saveCountsAction } from "../actions";
import { ST_LABEL, ST_TONE } from "../labels";

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- raw SQL row; fields documented in db/migrations/0008
type Row = Record<string, any>;

const OUTCOME: Record<string, string> = {
  matched: "Matches", adjusted: "Records adjusted", marked_missing: "Marked missing", accepted_no_change: "No change (accepted)",
};

export default async function StocktakePage({ params }: PageProps<"/stocktakes/[id]">) {
  const user = await pageUser("catalogue.view");
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/.test(id)) notFound();
  const [s] = await sql<Row[]>`
    SELECT s.*, location_breadcrumb(s.location_id) AS crumb, (SELECT site_id FROM locations WHERE id = s.location_id) AS site_id, c.name AS category, u.display_name AS starter,
      sb.display_name AS submitter, rb.display_name AS reconciler
    FROM stocktakes s LEFT JOIN categories c ON c.id = s.category_id JOIN users u ON u.id = s.started_by
    LEFT JOIN users sb ON sb.id = s.submitted_by LEFT JOIN users rb ON rb.id = s.reconciled_by
    WHERE s.id = ${id} AND s.organisation_id = ${user.organisationId}`;
  if (!s) notFound();
  const tree = sql`WITH RECURSIVE t AS (SELECT id FROM locations WHERE id = ${s.location_id} UNION ALL SELECT l.id FROM locations l JOIN t ON l.parent_id = t.id) SELECT id FROM t`;
  const [lines, elsewhere, places, products] = await Promise.all([
    sql<Row[]>`SELECT l.*, p.name AS product_name, p.unit, p.allows_decimal, x.asset_code,
                 location_breadcrumb(l.location_id) AS place, location_breadcrumb(l.home_location_id) AS home
               FROM stocktake_lines l JOIN products p ON p.id = l.product_id LEFT JOIN assets x ON x.id = l.asset_id
               WHERE l.stocktake_id = ${id} ORDER BY place, p.name, x.asset_code NULLS FIRST`,
    // Things that belong here but weren't on the shelves at the start: not missing, just elsewhere.
    sql<Row[]>`SELECT p.name AS product_name, p.unit, NULL::text AS asset_code, b.state::text AS state, sum(b.quantity) AS quantity,
                 location_breadcrumb(b.current_location_id) AS place, e.name AS event_name
               FROM stock_balances b JOIN products p ON p.id = b.product_id LEFT JOIN events e ON e.id = b.custody_event_id
               WHERE b.organisation_id = ${user.organisationId} AND b.quantity > 0 AND b.home_location_id IN (${tree})
                 AND (${s.category_id}::uuid IS NULL OR p.category_id = ${s.category_id}::uuid)
                 AND NOT (b.state = 'stored' AND b.custody_event_id IS NULL AND b.current_location_id IN (${tree}))
               GROUP BY p.name, p.unit, b.state, b.current_location_id, e.name
               UNION ALL
               SELECT p.name, p.unit, x.asset_code, x.state::text, 1, location_breadcrumb(x.current_location_id), e.name
               FROM assets x JOIN products p ON p.id = x.product_id LEFT JOIN events e ON e.id = x.custody_event_id
               WHERE x.organisation_id = ${user.organisationId} AND x.retired_at IS NULL AND x.home_location_id IN (${tree})
                 AND (${s.category_id}::uuid IS NULL OR p.category_id = ${s.category_id}::uuid)
                 AND NOT (x.state = 'stored' AND x.current_location_id IN (${tree}))
               ORDER BY 1, 3 NULLS FIRST LIMIT 300`,
    sql<Row[]>`SELECT id, location_breadcrumb(id) AS crumb FROM locations WHERE id IN (${tree}) AND NOT is_archived ORDER BY crumb`,
    sql<Row[]>`SELECT id, name, unit FROM products WHERE organisation_id = ${user.organisationId} AND tracking_type <> 'serialised'
                 AND NOT is_archived AND (${s.category_id}::uuid IS NULL OR category_id = ${s.category_id}::uuid) ORDER BY name`,
  ]);

  const counting = s.status === "counting" && can(user, "stocktake.count", s.site_id);
  const reconciling = s.status === "submitted" && can(user, "stocktake.reconcile", s.site_id);
  const cancellable = (s.status === "counting" || s.status === "submitted") && can(user, "stocktake.reconcile", s.site_id);
  const uncounted = lines.filter((l) => l.counted === null).length;
  const diffs = lines.filter((l) => l.counted !== null && Number(l.counted) !== Number(l.expected));
  const groups = new Map<string, Row[]>();
  for (const l of lines) groups.set(l.place, [...(groups.get(l.place) ?? []), l]);

  return (
    <>
      <PageHeader title={`${s.reference}: ${s.crumb}`}
        subtitle={<>Started {fmtDateTime(s.started_at)} by {s.starter}{s.category && <> · Category: {s.category}</>}
          {s.submitted_at && <> · Submitted {fmtDateTime(s.submitted_at)} by {s.submitter}</>}
          {s.reconciled_at && <> · Reconciled {fmtDateTime(s.reconciled_at)} by {s.reconciler}</>}</>}
        actions={<div className="flex items-center gap-2 no-print"><Badge tone={ST_TONE[s.status]}>{ST_LABEL[s.status]}</Badge><PrintButton label="Print count sheet" /></div>} />

      <p className="text-sm text-muted mb-4 no-print">
        <Link href="/stocktakes" className="underline">All stocktakes</Link> · {lines.length} line(s) · {uncounted} not counted yet · {diffs.length} difference(s).
        {s.notes && <> Notes: {s.notes}</>}
      </p>

      <div className="grid gap-5">
        <Panel title={counting ? "Count" : "Counts"}>
          {lines.length ? (
            counting ? (
              <ActionForm keepValues action={saveCountsAction} submitLabel="Save counts" className="grid gap-4">
                <input type="hidden" name="stocktakeId" value={id} />
                <CountTable groups={groups} editable />
                <p className="text-xs text-muted no-print">Leave a box empty if you haven&apos;t counted it yet. Saving never changes stock.</p>
                <button type="submit" name="submit" value="1" className="btn btn-secondary no-print w-fit">Save and submit for checking</button>
              </ActionForm>
            ) : <CountTable groups={groups} />
          ) : <Empty>Nothing was recorded as stored here when the count started. Use &ldquo;Found something else&rdquo; for anything on the shelves.</Empty>}
        </Panel>

        {counting && (
          <Panel title="Found something else?" className="no-print">
            <p className="text-sm text-muted mb-3">Add stock found here that wasn&apos;t on the list. For a tagged item, <Link href="/scan" className="underline">scan its tag</Link> to see where it belongs.</p>
            <ActionForm action={addFoundAction} submitLabel="Add" className="grid gap-3 sm:grid-cols-2" resetOnSuccess>
              <input type="hidden" name="stocktakeId" value={id} />
              <Field label="Equipment" name="productId">
                <select id="productId" name="productId" required className="input"><option value="">Choose…</option>{products.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select></Field>
              <Field label="Found at" name="locationId">
                <select id="locationId" name="locationId" required className="input">{places.map((p) => <option key={p.id} value={p.id}>{p.crumb}</option>)}</select></Field>
              <Field label="How many" name="counted"><input id="counted" name="counted" type="number" min="0" step="any" required className="input" /></Field>
              <Field label="Note" name="note"><input id="note" name="note" className="input" /></Field>
            </ActionForm>
          </Panel>
        )}

        {s.status !== "counting" && diffs.length > 0 && (
          <Panel title="Differences" className="no-print">
            <p className="text-sm text-muted mb-3">
              {reconciling ? "Check each difference. Adjusting writes an audited correction (or marks a tagged item missing and opens an issue). Every decision needs a note."
                : "Each difference is reconciled by someone with permission to adjust stock."}
            </p>
            <div className="grid gap-3">
              {diffs.map((l) => (
                <div key={l.id} className="border border-line rounded p-3">
                  <div className="flex flex-wrap items-baseline justify-between gap-2">
                    <div><strong>{l.product_name}</strong> {l.asset_code && <span className="font-mono">{l.asset_code}</span>}
                      <div className="text-xs text-muted">{l.place}{l.home !== l.place && <> · belongs to {l.home}</>}</div></div>
                    <div className="text-sm">Expected {fmtQty(l.expected, l.unit)}, counted {fmtQty(l.counted, l.unit)}
                      {l.outcome && <> · <Badge tone="ok">{OUTCOME[l.outcome]}</Badge></>}</div>
                  </div>
                  {l.note && <p className="text-sm mt-1">Counter&apos;s note: {l.note}</p>}
                  {l.outcome_note && <p className="text-sm mt-1">Decision note: {l.outcome_note}</p>}
                  {reconciling && !l.outcome && (
                    <ActionForm action={reconcileAction} submitLabel="Record decision" inline className="mt-2">
                      <input type="hidden" name="stocktakeId" value={id} />
                      <input type="hidden" name="lineId" value={l.id} />
                      <select name="decision" aria-label="Decision" className="input w-auto">
                        <option value="adjust">{l.asset_id ? (Number(l.counted) === 0 ? "Mark missing" : "Confirm found") : "Adjust records to the count"}</option>
                        <option value="accept">Keep records as they are</option>
                      </select>
                      <input name="note" required aria-label="Note" placeholder="Why? (required)" className="input flex-1 min-w-48" />
                    </ActionForm>
                  )}
                </div>
              ))}
            </div>
          </Panel>
        )}

        <Panel title="Belongs here but not in the count">
          <p className="text-sm text-muted mb-3">These weren&apos;t stored here when the count started (out at an event, in transit, quarantined, missing or stored elsewhere), so they aren&apos;t expected on the shelves and won&apos;t be treated as missing.</p>
          {elsewhere.length ? (
            <div className="overflow-x-auto -mx-4"><table className="tbl">
              <thead><tr><th>Equipment</th><th>State</th><th>Where</th><th className="num">Quantity</th></tr></thead>
              <tbody>{elsewhere.map((e, i) => (
                <tr key={i}><td>{e.product_name} {e.asset_code && <span className="font-mono">{e.asset_code}</span>}</td>
                  <td><Badge tone={STATE_LABEL[e.state]?.tone ?? "off"}>{STATE_LABEL[e.state]?.label ?? e.state}</Badge></td>
                  <td className="text-sm">{e.event_name ? <>Event: {e.event_name}</> : e.place ?? "—"}</td>
                  <td className="num">{fmtQty(e.quantity, e.unit)}</td></tr>
              ))}</tbody>
            </table></div>
          ) : <Empty>Everything that belongs here is on the shelves.</Empty>}
        </Panel>

        {cancellable && (
          <div className="no-print">
            <ActionForm action={cancelStocktakeAction} submitLabel="Cancel this stocktake" submitClass="btn btn-secondary">
              <input type="hidden" name="stocktakeId" value={id} />
            </ActionForm>
          </div>
        )}
      </div>
    </>
  );
}

function CountTable({ groups, editable = false }: { groups: Map<string, Row[]>; editable?: boolean }) {
  return (
    <div className="grid gap-4">
      {[...groups.entries()].map(([place, rows]) => (
        <div key={place} className="break-inside-avoid">
          <h3 className="font-semibold text-sm mb-1">{place}</h3>
          <div className="overflow-x-auto"><table className="tbl">
            <thead><tr><th>Equipment</th><th className="num">Expected</th><th className="num">Counted</th><th>Note</th></tr></thead>
            <tbody>{rows.map((l) => (
              <tr key={l.id}>
                <td>{l.product_name} {l.asset_code && <span className="font-mono">{l.asset_code}</span>}
                  {l.home !== l.place && <div className="text-xs text-muted">Belongs to {l.home}</div>}
                  {l.added_during_count && <div className="text-xs text-muted">Found during count</div>}</td>
                <td className="num">{l.asset_id ? "1" : fmtQty(l.expected, l.unit)}</td>
                <td className="num">
                  {editable ? (l.asset_id ? (
                    <select name={`count_${l.id}`} defaultValue={l.counted === null ? "" : String(Number(l.counted))} aria-label={`Count for ${l.asset_code}`} className="input w-auto">
                      <option value="">Not checked</option><option value="1">Found</option><option value="0">Not found</option>
                    </select>
                  ) : (
                    <input name={`count_${l.id}`} type="number" min="0" step={l.allows_decimal ? "any" : "1"} defaultValue={l.counted === null ? "" : Number(l.counted)}
                      aria-label={`Count for ${l.product_name}`} className="input w-24 text-right" />
                  )) : l.counted === null ? "—" : l.asset_id ? (Number(l.counted) ? "Found" : "Not found") : fmtQty(l.counted, l.unit)}
                </td>
                <td>{editable ? <input name={`note_${l.id}`} defaultValue={l.note ?? ""} aria-label="Note" className="input" /> : <span className="text-sm">{l.note}</span>}</td>
              </tr>
            ))}</tbody>
          </table></div>
        </div>
      ))}
    </div>
  );
}
