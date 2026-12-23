import Link from "next/link";
import { notFound } from "next/navigation";
import { ActionForm, Field } from "@/components/ActionForm";
import { Badge, Empty, LinkButton, PageHeader, Panel } from "@/components/ui";
import { fmtDate, fmtDateTime, fmtQty } from "@/lib/format";
import { pageUser } from "@/server/auth/page";
import { can } from "@/server/auth/session";
import { sql } from "@/server/db";
import {
  addTemplateItemAction, archiveTemplateAction, removeTemplateItemAction, updateTemplateAction, updateTemplateItemAction,
} from "../../actions";

const small = "btn btn-secondary !min-h-8 !py-1 !text-xs";
const hours = (m: number | null) => (m === null ? "" : String(Math.round((m / 60) * 100) / 100));
const fmtHours = (m: number | null) => (m === null ? "not set" : `${hours(m)} h`);

export default async function TemplatePage({ params }: PageProps<"/kits/templates/[id]">) {
  const user = await pageUser("catalogue.view");
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/.test(id)) notFound();
  const [t] = await sql`SELECT * FROM event_templates WHERE id = ${id} AND organisation_id = ${user.organisationId}`;
  if (!t) notFound();
  const manage = can(user, "kits.manage") && !t.is_archived;
  const [items, products, kits, events] = await Promise.all([
    sql`SELECT i.*, p.name AS product_name, p.code AS product_code, p.unit, p.allows_decimal, k.name AS kit_name
        FROM event_template_items i LEFT JOIN products p ON p.id = i.product_id LEFT JOIN kits k ON k.id = i.kit_id
        WHERE i.template_id = ${id} ORDER BY i.sort_order, i.id`,
    manage ? sql`SELECT id, name, code FROM products WHERE organisation_id = ${user.organisationId} AND NOT is_archived ORDER BY lower(name)` : Promise.resolve([]),
    manage ? sql`SELECT id, name FROM kits WHERE organisation_id = ${user.organisationId} AND NOT is_archived ORDER BY lower(name)` : Promise.resolve([]),
    sql`SELECT DISTINCT ON (e.id) e.id, e.name, e.reference, e.start_at FROM event_requirements r JOIN events e ON e.id = r.event_id
        WHERE r.source_template_id = ${id} AND e.organisation_id = ${user.organisationId} ORDER BY e.id, e.start_at DESC LIMIT 10`,
  ]);

  return (
    <>
      <PageHeader
        title={t.name}
        subtitle={<><Link href="/kits" className="hover:underline">Kits & Templates</Link>{t.event_type ? ` · ${t.event_type}` : ""} · updated {fmtDateTime(t.updated_at)}{" "}
          {t.is_archived && <Badge tone="off">Archived</Badge>} {t.is_demo && <Badge tone="info">Demo</Badge>}</>}
        actions={!t.is_archived && can(user, "events.manage") ? <LinkButton href={`/events/new?template=${id}`} variant="primary">Create event from template</LinkButton> : null}
      />
      <div className="grid gap-5">
        {t.description && <p className="text-sm">{t.description}</p>}
        <p className="text-sm text-muted">Default timings: event length {fmtHours(t.default_duration_minutes)}, preparation {fmtHours(t.default_prep_minutes)} before, equipment back {fmtHours(t.default_return_minutes)} after.</p>

        <Panel title="Standard kit list">
          {items.length ? (
            <div className="overflow-x-auto -m-4"><table className="tbl">
              <thead><tr><th>Item or kit</th><th className="num">Qty</th><th>Notes</th>{manage && <th className="no-print">Change</th>}</tr></thead>
              <tbody>{items.map((i) => (
                <tr key={i.id}>
                  <td>{i.product_id
                    ? <Link href={`/inventory/${i.product_id}`} className="hover:underline">{i.product_name}</Link>
                    : <><Badge tone="info">Kit</Badge> <Link href={`/kits/${i.kit_id}`} className="hover:underline">{i.kit_name}</Link></>}
                    {i.product_code && <span className="text-xs text-muted"> · {i.product_code}</span>}</td>
                  <td className="num">{fmtQty(i.quantity, i.kit_id ? undefined : i.unit)}</td>
                  <td>{i.notes ?? ""}</td>
                  {manage && (
                    <td className="no-print">
                      <details><summary className="cursor-pointer text-sm text-info">Edit</summary>
                        <div className="grid gap-2 mt-2 min-w-64">
                          <ActionForm keepValues action={updateTemplateItemAction} submitLabel="Save line" className="grid gap-2" submitClass={small}>
                            <input type="hidden" name="templateId" value={id} /><input type="hidden" name="itemId" value={i.id} />
                            <Field label="Quantity" name={`q-${i.id}`}><input id={`q-${i.id}`} name="quantity" type="number" min="0" step={i.allows_decimal ? "any" : "1"} defaultValue={Number(i.quantity)} className="input" required /></Field>
                            <Field label="Notes" name={`n-${i.id}`}><input id={`n-${i.id}`} name="notes" defaultValue={i.notes ?? ""} className="input" /></Field>
                          </ActionForm>
                          <ActionForm action={removeTemplateItemAction} submitLabel="Remove line" pendingLabel="Removing…" inline submitClass={`${small} !text-bad`}>
                            <input type="hidden" name="templateId" value={id} /><input type="hidden" name="itemId" value={i.id} />
                          </ActionForm>
                        </div>
                      </details>
                    </td>
                  )}
                </tr>
              ))}</tbody>
            </table></div>
          ) : <Empty>No lines yet.{manage ? " Add items or kits below." : ""}</Empty>}
          {manage && (
            <div className="mt-6 pt-4 border-t border-line no-print">
              <ActionForm action={addTemplateItemAction} submitLabel="Add to template" pendingLabel="Adding…" resetOnSuccess className="grid gap-2 sm:grid-cols-[2fr_7rem_1fr] sm:items-end">
                <input type="hidden" name="templateId" value={id} />
                <Field label="Item or kit" name="ref">
                  <select id="ref" name="ref" className="input" required><option value="">Choose…</option>
                    {kits.length > 0 && <optgroup label="Kits">{kits.map((k) => <option key={k.id} value={`k:${k.id}`}>{k.name}</option>)}</optgroup>}
                    <optgroup label="Equipment">{products.map((p) => <option key={p.id} value={`p:${p.id}`}>{p.name} ({p.code})</option>)}</optgroup>
                  </select></Field>
                <Field label="Quantity" name="quantity"><input id="quantity" name="quantity" type="number" min="0" step="any" defaultValue={1} className="input" required /></Field>
                <Field label="Notes" name="notes"><input id="notes" name="notes" className="input" /></Field>
              </ActionForm>
            </div>
          )}
        </Panel>

        <div className="grid gap-5 lg:grid-cols-2">
          <Panel title="Events that used this template">
            {events.length ? (
              <ul className="text-sm space-y-1">{events.map((e) => <li key={e.id}><Link href={`/events/${e.id}`} className="hover:underline">{e.name}</Link> <span className="text-muted">{e.reference} · {fmtDate(e.start_at)}</span></li>)}</ul>
            ) : <p className="text-sm text-muted">Not used yet.</p>}
            <p className="text-xs text-muted mt-2">Events keep the copy they were given, so editing this template won&apos;t change them.</p>
          </Panel>
          {can(user, "kits.manage") && (
            <Panel title="Template details">
              {manage && (
                <ActionForm keepValues action={updateTemplateAction} submitLabel="Save details" className="grid gap-2">
                  <input type="hidden" name="templateId" value={id} /><input type="hidden" name="version" value={t.version} />
                  <Field label="Name" name="name"><input id="name" name="name" defaultValue={t.name} className="input" required /></Field>
                  <Field label="Event type" name="eventType"><input id="eventType" name="eventType" defaultValue={t.event_type ?? ""} className="input" /></Field>
                  <Field label="Description" name="description"><textarea id="description" name="description" defaultValue={t.description ?? ""} rows={2} className="input" /></Field>
                  <div className="grid grid-cols-3 gap-2">
                    <Field label="Event length (hours)" name="durationHours"><input id="durationHours" name="durationHours" type="number" min="0.25" step="0.25" defaultValue={hours(t.default_duration_minutes)} className="input" /></Field>
                    <Field label="Prep before (hours)" name="prepHours"><input id="prepHours" name="prepHours" type="number" min="0" step="0.25" defaultValue={hours(t.default_prep_minutes)} className="input" /></Field>
                    <Field label="Return after (hours)" name="returnHours"><input id="returnHours" name="returnHours" type="number" min="0" step="0.25" defaultValue={hours(t.default_return_minutes)} className="input" /></Field>
                  </div>
                </ActionForm>
              )}
              <div className={manage ? "mt-4 pt-4 border-t border-line" : ""}>
                <ActionForm action={archiveTemplateAction} submitLabel={t.is_archived ? "Restore template" : "Archive template"} inline submitClass="btn btn-secondary">
                  <input type="hidden" name="templateId" value={id} /><input type="hidden" name="archived" value={t.is_archived ? "0" : "1"} />
                </ActionForm>
              </div>
            </Panel>
          )}
        </div>
      </div>
    </>
  );
}
