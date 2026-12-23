import Link from "next/link";
import { notFound } from "next/navigation";
import { ActionForm, Field } from "@/components/ActionForm";
import { Badge, Empty, PageHeader, Panel } from "@/components/ui";
import { dateToLondonLocal, fmtDate, fmtDateTime, fmtQty, londonLocalToDate } from "@/lib/format";
import { pageUser } from "@/server/auth/page";
import { can } from "@/server/auth/session";
import { sql } from "@/server/db";
import { expandKit } from "@/server/services/events";
import { kitBuildability } from "@/server/services/kits";
import {
  addComponentAction, archiveKitAction, duplicateKitAction, moveComponentAction, removeComponentAction,
  substituteAction, updateComponentAction, updateKitAction,
} from "../actions";

const small = "btn btn-secondary !min-h-8 !py-1 !text-xs";
const s = (v: unknown) => (typeof v === "string" && v ? v : null);

export default async function KitPage({ params, searchParams }: PageProps<"/kits/[id]">) {
  const user = await pageUser("catalogue.view");
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/.test(id)) notFound();
  const [k] = await sql`SELECT * FROM kits WHERE id = ${id} AND organisation_id = ${user.organisationId}`;
  if (!k) notFound();
  const manage = can(user, "kits.manage") && !k.is_archived;
  const sp = await searchParams;

  // Availability window for "how many can I make?" (defaults to today, London time).
  const today = dateToLondonLocal(new Date()).slice(0, 10);
  const from = s(sp.from) ?? today;
  const to = s(sp.to) ?? from;
  const period = { start: londonLocalToDate(`${from}T00:00`), end: londonLocalToDate(`${to}T23:59`) };
  const periodOk = period.end > period.start;

  const [components, subs, products, kits, parents, templates, recentEvents, flat, build, sites] = await Promise.all([
    sql`SELECT kc.*, p.name AS product_name, p.code AS product_code, p.unit, p.allows_decimal, p.is_archived AS product_archived,
               ck.name AS child_name, ck.is_archived AS child_archived
        FROM kit_components kc LEFT JOIN products p ON p.id = kc.product_id LEFT JOIN kits ck ON ck.id = kc.child_kit_id
        WHERE kc.kit_id = ${id} ORDER BY kc.sort_order, kc.id`,
    sql`SELECT s.component_id, s.product_id, p.name FROM kit_component_substitutes s JOIN kit_components kc ON kc.id = s.component_id
        JOIN products p ON p.id = s.product_id WHERE kc.kit_id = ${id} ORDER BY p.name`,
    manage ? sql`SELECT id, name, code FROM products WHERE organisation_id = ${user.organisationId} AND NOT is_archived ORDER BY lower(name)` : Promise.resolve([]),
    manage ? sql`SELECT id, name FROM kits WHERE organisation_id = ${user.organisationId} AND NOT is_archived AND id <> ${id} ORDER BY lower(name)` : Promise.resolve([]),
    sql`SELECT DISTINCT k.id, k.name FROM kit_components kc JOIN kits k ON k.id = kc.kit_id WHERE kc.child_kit_id = ${id} ORDER BY k.name`,
    sql`SELECT DISTINCT t.id, t.name FROM event_template_items i JOIN event_templates t ON t.id = i.template_id WHERE i.kit_id = ${id} ORDER BY t.name`,
    sql`SELECT DISTINCT ON (e.id) e.id, e.name, e.reference, e.start_at FROM event_requirements r JOIN events e ON e.id = r.event_id
        WHERE r.source_kit_id = ${id} AND e.organisation_id = ${user.organisationId} ORDER BY e.id, e.start_at DESC LIMIT 10`,
    expandKit(sql, user, id, 1, true),
    periodOk ? kitBuildability(sql, user, id, period) : Promise.resolve(null),
    sql<{ id: string; name: string }[]>`SELECT id, name FROM locations WHERE organisation_id = ${user.organisationId} AND type = 'site'
        AND (NOT is_archived OR id = ${k.venue_site_id} OR id = ${k.source_site_id}) ORDER BY sort_order, name`,
  ]);
  const names = new Map<string, { name: string; unit: string }>(
    (await sql`SELECT id, name, unit FROM products WHERE id = ANY(${flat.map((f) => f.productId)}::uuid[])`).map((p) => [p.id, { name: p.name, unit: p.unit }]),
  );
  const subsBy = new Map<string, { product_id: string; name: string }[]>();
  for (const x of subs) subsBy.set(x.component_id, [...(subsBy.get(x.component_id) ?? []), { product_id: x.product_id, name: x.name }]);
  const hasNested = components.some((c) => c.child_kit_id);

  return (
    <>
      <PageHeader
        title={k.name}
        subtitle={<><Link href="/kits" className="hover:underline">Kits & Templates</Link>{k.code ? ` · ${k.code}` : ""} · updated {fmtDateTime(k.updated_at)}{" "}
          {k.is_standard && <Badge tone="ok">Standard kit</Badge>} {k.is_archived && <Badge tone="off">Archived</Badge>} {k.is_demo && <Badge tone="info">Demo</Badge>}</>}
      />
      <div className="grid gap-5">
        {k.description && <p className="text-sm">{k.description}</p>}
        {k.handling_instructions && <p className="text-sm bg-warn-bg text-warn rounded p-2"><strong>Handling:</strong> {k.handling_instructions}</p>}

        <Panel title="Contents">
          {components.length ? (
            <div className="overflow-x-auto -m-4"><table className="tbl">
              <thead><tr><th>Item or kit</th><th className="num">Qty per kit</th><th>Notes</th>{manage && <th className="no-print">Change</th>}</tr></thead>
              <tbody>{components.map((c, i) => (
                <tr key={c.id}>
                  <td>
                    {c.product_id
                      ? <Link href={`/inventory/${c.product_id}`} className="hover:underline">{c.product_name}</Link>
                      : <><Badge tone="info">Kit</Badge> <Link href={`/kits/${c.child_kit_id}`} className="hover:underline">{c.child_name}</Link></>}
                    {c.product_code && <span className="text-xs text-muted"> · {c.product_code}</span>}{" "}
                    {c.is_optional && <Badge tone="off">Optional</Badge>}
                    {(c.product_archived || c.child_archived) && <> <Badge tone="warn">Archived</Badge></>}
                    {(subsBy.get(c.id)?.length ?? 0) > 0 && (
                      <div className="text-xs text-muted mt-1">Can substitute: {subsBy.get(c.id)!.map((x, j) => (
                        <span key={x.product_id}>{j > 0 && ", "}{x.name}
                          {manage && <ActionForm action={substituteAction} submitLabel="✕" inline submitClass="ml-1 text-bad underline text-xs" pendingLabel="…">
                            <input type="hidden" name="kitId" value={id} /><input type="hidden" name="componentId" value={c.id} />
                            <input type="hidden" name="productId" value={x.product_id} /><input type="hidden" name="present" value="0" />
                          </ActionForm>}
                        </span>))}</div>
                    )}
                  </td>
                  <td className="num">{fmtQty(c.quantity, c.child_kit_id ? undefined : c.unit)}</td>
                  <td>{c.notes ?? ""}</td>
                  {manage && (
                    <td className="no-print">
                      <details>
                        <summary className="cursor-pointer text-sm text-info">Edit</summary>
                        <div className="grid gap-2 mt-2 min-w-64">
                          <ActionForm keepValues action={updateComponentAction} submitLabel="Save line" className="grid gap-2" submitClass={small}>
                            <input type="hidden" name="kitId" value={id} /><input type="hidden" name="componentId" value={c.id} />
                            <Field label="Quantity" name={`q-${c.id}`}><input id={`q-${c.id}`} name="quantity" type="number" min="0" step={c.allows_decimal ? "any" : "1"} defaultValue={Number(c.quantity)} className="input" required /></Field>
                            <label className="text-sm inline-flex gap-1 items-center"><input type="checkbox" name="isOptional" defaultChecked={c.is_optional} /> Optional</label>
                            <Field label="Notes" name={`n-${c.id}`}><input id={`n-${c.id}`} name="notes" defaultValue={c.notes ?? ""} className="input" /></Field>
                          </ActionForm>
                          {c.product_id && (
                            <ActionForm action={substituteAction} submitLabel="Allow substitute" inline submitClass={small}>
                              <input type="hidden" name="kitId" value={id} /><input type="hidden" name="componentId" value={c.id} /><input type="hidden" name="present" value="1" />
                              <select name="productId" className="input !w-auto" aria-label="Substitute item" required><option value="">Substitute…</option>
                                {products.filter((p) => p.id !== c.product_id).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select>
                            </ActionForm>
                          )}
                          <div className="flex flex-wrap gap-2">
                            {i > 0 && <ActionForm action={moveComponentAction} submitLabel="Move up" inline submitClass={small}>
                              <input type="hidden" name="kitId" value={id} /><input type="hidden" name="componentId" value={c.id} /><input type="hidden" name="direction" value="up" /></ActionForm>}
                            {i < components.length - 1 && <ActionForm action={moveComponentAction} submitLabel="Move down" inline submitClass={small}>
                              <input type="hidden" name="kitId" value={id} /><input type="hidden" name="componentId" value={c.id} /><input type="hidden" name="direction" value="down" /></ActionForm>}
                            <ActionForm action={removeComponentAction} submitLabel="Remove line" pendingLabel="Removing…" inline submitClass={`${small} !text-bad`}>
                              <input type="hidden" name="kitId" value={id} /><input type="hidden" name="componentId" value={c.id} /></ActionForm>
                          </div>
                        </div>
                      </details>
                    </td>
                  )}
                </tr>
              ))}</tbody>
            </table></div>
          ) : <Empty>This kit is empty.{manage ? " Add items below." : ""}</Empty>}
          {manage && (
            <div className="mt-6 pt-4 border-t border-line no-print">
              <ActionForm action={addComponentAction} submitLabel="Add to kit" pendingLabel="Adding…" resetOnSuccess className="grid gap-2 sm:grid-cols-[2fr_7rem_1fr_auto] sm:items-end">
                <input type="hidden" name="kitId" value={id} />
                <Field label="Item or kit" name="ref">
                  <select id="ref" name="ref" className="input" required><option value="">Choose…</option>
                    <optgroup label="Equipment">{products.map((p) => <option key={p.id} value={`p:${p.id}`}>{p.name} ({p.code})</option>)}</optgroup>
                    {kits.length > 0 && <optgroup label="Kits (nested)">{kits.map((x) => <option key={x.id} value={`k:${x.id}`}>{x.name}</option>)}</optgroup>}
                  </select></Field>
                <Field label="Quantity" name="quantity"><input id="quantity" name="quantity" type="number" min="0" step="any" defaultValue={1} className="input" required /></Field>
                <Field label="Notes" name="notes"><input id="notes" name="notes" className="input" /></Field>
                <label className="text-sm inline-flex gap-1 items-center sm:mb-2.5"><input id="addOptional" type="checkbox" name="isOptional" /> Optional</label>
              </ActionForm>
            </div>
          )}
        </Panel>

        <div className="grid gap-5 lg:grid-cols-2">
          <Panel title="How many can I make?">
            <form className="no-print flex flex-wrap gap-2 items-end mb-3">
              <div className="field"><label htmlFor="bfrom">From</label><input id="bfrom" name="from" type="date" defaultValue={from} className="input" /></div>
              <div className="field"><label htmlFor="bto">To</label><input id="bto" name="to" type="date" defaultValue={to} className="input" /></div>
              <button className="btn btn-secondary">Check</button>
            </form>
            {!periodOk ? <p className="text-sm text-bad">The end date must be on or after the start date.</p>
              : !build || !build.lines.length ? <Empty>Add required items to see availability.</Empty>
              : (<>
                <p className="text-sm mb-2">
                  <strong>{build.overall}</strong> complete kit{build.overall === 1 ? "" : "s"} free across all sites ({fmtDate(period.start)}{to !== from ? ` to ${fmtDate(period.end)}` : ""}).
                  {build.bySite.length > 0 && <> Per site: {build.bySite.map((b, j) => <span key={b.siteId}>{j > 0 && ", "}{b.siteName} {b.copies}</span>)}.</>}
                </p>
                <div className="overflow-x-auto -mx-4"><table className="tbl">
                  <thead><tr><th>Required item</th><th className="num">Per kit</th><th className="num">Free</th><th className="num">Enough for</th></tr></thead>
                  <tbody>{build.lines.map((l) => (
                    <tr key={l.productId}><td>{names.get(l.productId)?.name}</td><td className="num">{fmtQty(l.perKit)}</td><td className="num">{fmtQty(l.free)}</td>
                      <td className="num">{l.copies === build.overall ? <Badge tone={l.copies > 0 ? "warn" : "bad"}>{l.copies} (limit)</Badge> : l.copies}</td></tr>
                  ))}</tbody>
                </table></div>
                <p className="text-xs text-muted mt-2">A guide only: nothing is reserved. Optional lines are not counted. Free means not booked by other events in this period and not damaged or missing.</p>
              </>)}
          </Panel>

          <div className="grid gap-5 content-start">
            {hasNested && (
              <Panel title="Full list (nested kits expanded)">
                <ul className="text-sm space-y-0.5">{[...flat].sort((a, b) => (names.get(a.productId)?.name ?? "").localeCompare(names.get(b.productId)?.name ?? "")).map((f) => (
                  <li key={f.productId} className="flex justify-between gap-2"><span>{names.get(f.productId)?.name} {f.isOptional && <Badge tone="off">Optional</Badge>}</span>
                    <span className="tabular-nums">{fmtQty(f.quantity, names.get(f.productId)?.unit)}</span></li>))}</ul>
              </Panel>
            )}
            <Panel title="Where it's used">
              {parents.length + templates.length + recentEvents.length === 0 ? <p className="text-sm text-muted">Not used yet.</p> : (
                <ul className="text-sm space-y-1">
                  {parents.map((p) => <li key={p.id}>Inside kit <Link href={`/kits/${p.id}`} className="hover:underline">{p.name}</Link></li>)}
                  {templates.map((t) => <li key={t.id}>In template <Link href={`/kits/templates/${t.id}`} className="hover:underline">{t.name}</Link></li>)}
                  {recentEvents.map((e) => <li key={e.id}>Event <Link href={`/events/${e.id}`} className="hover:underline">{e.name}</Link> <span className="text-muted">{e.reference} · {fmtDate(e.start_at)}</span></li>)}
                </ul>
              )}
              <p className="text-xs text-muted mt-2">Events keep the copy they were given, so editing this kit won&apos;t change them.</p>
            </Panel>
          </div>
        </div>

        {can(user, "kits.manage") && (
          <div className="grid gap-5 lg:grid-cols-2 no-print">
            {manage && (
              <Panel title="Kit details">
                <ActionForm keepValues action={updateKitAction} submitLabel="Save details" className="grid gap-2">
                  <input type="hidden" name="kitId" value={id} /><input type="hidden" name="version" value={k.version} />
                  <Field label="Name" name="name"><input id="name" name="name" defaultValue={k.name} className="input" required /></Field>
                  <Field label="Code (optional)" name="code"><input id="code" name="code" defaultValue={k.code ?? ""} className="input" /></Field>
                  <Field label="Description" name="description"><textarea id="description" name="description" defaultValue={k.description ?? ""} rows={2} className="input" /></Field>
                  <Field label="Handling instructions" name="handlingInstructions" hint="Shown to whoever packs the kit."><textarea id="handlingInstructions" name="handlingInstructions" defaultValue={k.handling_instructions ?? ""} rows={2} className="input" /></Field>
                  <label className="text-sm flex gap-2 items-center min-h-11"><input type="checkbox" name="isStandard" defaultChecked={k.is_standard} className="size-5" /> Standard kit: show it as a button on every event&apos;s kit list</label>
                  <Field label="Used at" name="venueSiteId" hint="Adding the kit to an event with no venue sets it to this one, which brings in the built-in kit there.">
                    <select id="venueSiteId" name="venueSiteId" defaultValue={k.venue_site_id ?? ""} className="input"><option value="">Anywhere</option>{sites.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</select></Field>
                  <Field label="Kept at" name="sourceSiteId" hint="Where this kit is reserved from.">
                    <select id="sourceSiteId" name="sourceSiteId" defaultValue={k.source_site_id ?? ""} className="input"><option value="">Any site</option>{sites.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</select></Field>
                </ActionForm>
              </Panel>
            )}
            <Panel title="Copy or archive">
              <ActionForm action={duplicateKitAction} submitLabel="Make a copy" pendingLabel="Copying…" className="grid gap-2">
                <input type="hidden" name="kitId" value={id} />
                <Field label="Name for the copy" name="copyName"><input id="copyName" name="name" defaultValue={`${k.name} (copy)`} className="input" required /></Field>
              </ActionForm>
              <div className="mt-4 pt-4 border-t border-line">
                <p className="text-sm text-muted mb-1">{k.is_archived ? "Restore this kit so it can be added to events again." : "Archiving hides this kit from pickers. Nothing is deleted and events keep their copies."}</p>
                <ActionForm action={archiveKitAction} submitLabel={k.is_archived ? "Restore kit" : "Archive kit"} inline submitClass="btn btn-secondary">
                  <input type="hidden" name="kitId" value={id} /><input type="hidden" name="archived" value={k.is_archived ? "0" : "1"} />
                </ActionForm>
              </div>
            </Panel>
          </div>
        )}
      </div>
    </>
  );
}
