import Link from "next/link";
import { notFound } from "next/navigation";
import { ActionForm, Field } from "@/components/ActionForm";
import { EventFields } from "@/components/EventFields";
import { Badge, EVENT_STATUS, Empty, PageHeader, Panel } from "@/components/ui";
import { fmtDateTime, fmtQty } from "@/lib/format";
import { pageUser } from "@/server/auth/page";
import { can } from "@/server/auth/session";
import { sql } from "@/server/db";
import { eventBuiltIn } from "@/server/services/built-in";
import { eventExtras } from "@/server/services/extras";
import { parseRange, poolAvailability, requirementStatus } from "@/server/services/reservations";
import {
  addRequirementAction, autoAllocateAction, cancelEventAction, confirmEventAction, duplicateEventAction,
  releaseAllocationAction, removeRequirementAction, reservePoolAction, setVenueAction, updateEventAction,
} from "../actions";
import { IssueList, ISSUE_LIST_SQL_COLUMNS, ISSUE_LIST_SQL_FROM, type IssueListRow } from "../../issues/IssueList";
import { QuantityStepper } from "./QuantityStepper";
import { ExtraItems } from "./extras";
import { PickTab, ReturnsTab } from "./ops";

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- raw SQL row; fields documented in db/migrations/0002
type EventRow = Record<string, any>;

const TABS = [
  ["overview", "Overview"],
  ["kit", "Kit List"],
  ["pick", "Pick & Dispatch"],
  ["returns", "Returns & Put-away"],
  ["issues", "Issues"],
  ["history", "History"],
] as const;

export default async function EventPage({ params, searchParams }: PageProps<"/events/[id]">) {
  const user = await pageUser("events.view");
  const { id } = await params;
  const sp = await searchParams;
  const tab = (typeof sp.tab === "string" ? sp.tab : "overview") as (typeof TABS)[number][0];
  if (!/^[0-9a-f-]{36}$/.test(id)) notFound();
  const [e] = await sql`SELECT e.*, e.period::text AS period_text, s.name AS site_name, v.name AS venue_site_name, u.display_name AS organiser
                        FROM events e LEFT JOIN locations s ON s.id = e.site_id LEFT JOIN locations v ON v.id = e.venue_site_id LEFT JOIN users u ON u.id = e.organiser_id
                        WHERE e.id = ${id} AND e.organisation_id = ${user.organisationId}`;
  if (!e) notFound();
  const status = await requirementStatus(sql, user, id);
  const totals = status.reduce((a, s) => ({ req: a.req + s.required, alloc: a.alloc + Math.min(s.allocated, s.required - s.builtIn), fixed: a.fixed + s.builtIn, short: a.short + s.shortage }), { req: 0, alloc: 0, fixed: 0, short: 0 });
  const extras = await eventExtras(sql, user, id);
  const manage = can(user, "events.manage", [e.site_id, e.venue_site_id]) && !["closed", "cancelled"].includes(e.status);
  const st = EVENT_STATUS[e.status];
  // Picking and returns happen on a phone in a cupboard: keep the top of the page short there.
  const busy = tab === "pick" || tab === "returns" ? "max-md:hidden" : "";

  return (
    <>
      <PageHeader
        title={e.name}
        subtitle={<span className={busy}>{e.reference} · {fmtDateTime(e.start_at)} – {fmtDateTime(e.end_at)}{e.venue || e.venue_site_name ? ` · ${e.venue || e.venue_site_name}` : ""}{e.organiser ? ` · Organiser: ${e.organiser}` : ""}</span>}
        actions={<Badge tone={st.tone}>{st.label}</Badge>}
      />
      <div className={`flex flex-wrap gap-4 text-sm mb-4 ${busy}`}>
        <span><strong>{fmtQty(totals.req)}</strong> required</span>
        <span><strong>{fmtQty(totals.alloc)}</strong> reserved</span>
        {totals.fixed > 0 && <span><strong>{fmtQty(totals.fixed)}</strong> built in</span>}
        {extras.length > 0 && <span><strong>{extras.length}</strong> one-off {extras.length === 1 ? "item" : "items"}</span>}
        <span className={totals.short ? "text-bad font-semibold" : ""}>{totals.short ? `■ ${fmtQty(totals.short)} short` : "● No shortages"}</span>
        <span className="text-muted">Reserved {fmtDateTime(parseRange(e.period_text).start)} → {fmtDateTime(parseRange(e.period_text).end)}</span>
      </div>
      {e.shortage_acknowledgement && (
        <p className="mb-4 text-sm bg-warn-bg text-warn rounded p-2">▲ Confirmed with shortages acknowledged: “{e.shortage_acknowledgement}”</p>
      )}
      <nav aria-label="Event sections" className="no-print flex gap-1 overflow-x-auto border-b border-line mb-4">
        {TABS.map(([k, label]) => (
          <Link key={k} href={`/events/${id}?tab=${k}`} aria-current={tab === k ? "page" : undefined}
            className={`px-3 py-2 text-sm whitespace-nowrap border-b-2 ${tab === k ? "border-brand font-semibold" : "border-transparent text-muted hover:text-ink"}`}>{label}</Link>
        ))}
      </nav>
      {tab === "overview" && <Overview e={e} manage={manage} sites={await sql<{ id: string; name: string }[]>`SELECT id, name FROM locations WHERE organisation_id = ${user.organisationId} AND type = 'site' ORDER BY sort_order, name`} />}
      {tab === "kit" && <KitList e={e} user={user} status={status} manage={manage} extras={extras} />}
      {tab === "pick" && <PickTab e={{ id: e.id, status: e.status, site_id: e.site_id, venue_site_id: e.venue_site_id }} user={user} status={status} extras={extras} />}
      {tab === "returns" && <ReturnsTab e={{ id: e.id, status: e.status, site_id: e.site_id, venue_site_id: e.venue_site_id, close_exception: e.close_exception }} user={user} extras={extras} />}
      {tab === "issues" && (
        <EventIssues eventId={id} />
      )}
      {tab === "history" && <History eventId={id} />}
    </>
  );
}

async function Overview({ e, manage, sites }: { e: EventRow; manage: boolean; sites: { id: string; name: string }[] }) {
  return (
    <div className="grid gap-5">
      <Panel title="Details">
        <dl className="grid sm:grid-cols-2 gap-x-6 gap-y-2 text-sm">
          {[
            ["Event type", e.event_type], ["Held at", e.venue_site_name], ["Equipment from", e.site_name ?? "Any site"], ["Venue or room", e.venue], ["Department", e.department],
            ["Leader", e.leader_name], ["Preparation starts", fmtDateTime(e.prep_start)], ["Dispatch", fmtDateTime(e.dispatch_at)],
            ["Due back", fmtDateTime(e.return_due)], ["Turnaround", `${e.turnaround_minutes} min`], ["Access", e.access_instructions], ["Notes", e.notes],
          ].map(([k, v]) => (
            <div key={k as string} className="grid grid-cols-[9rem_1fr]"><dt className="text-muted">{k}</dt><dd>{v || "—"}</dd></div>
          ))}
          {e.external_source === "planning_center" && (
            <div className="grid grid-cols-[9rem_1fr]"><dt className="text-muted">Planning Center</dt>
              <dd>Imported{e.external_synced_at && <> {fmtDateTime(e.external_synced_at)}</>}.{" "}
                {e.external_url?.startsWith("https://") && <a href={e.external_url} className="underline" target="_blank" rel="noreferrer">Open in Planning Center</a>}{" "}
                <Link href="/events/planning-center" className="underline">Check for changes</Link></dd></div>
          )}
        </dl>
      </Panel>
      {manage && (
        <>
          <details className="bg-panel border border-line rounded-lg">
            <summary className="px-4 py-3 font-semibold cursor-pointer">Edit event</summary>
            <div className="p-4 border-t border-line">
              <p className="text-sm text-muted mb-3">Changing dates re-checks every reservation. If equipment would be double-booked the change is refused.</p>
              <ActionForm keepValues action={updateEventAction} submitLabel="Save changes">
                <input type="hidden" name="id" value={e.id} /><input type="hidden" name="version" value={e.version} />
                <EventFields sites={sites} v={e} />
              </ActionForm>
            </div>
          </details>
          <details className="bg-panel border border-line rounded-lg">
            <summary className="px-4 py-3 font-semibold cursor-pointer">Duplicate event</summary>
            <div className="p-4 border-t border-line">
              <p className="text-sm text-muted mb-3">Copies details and the kit list. Reservations, checklists and history are not copied; the new event is checked for availability separately.</p>
              <ActionForm action={duplicateEventAction} submitLabel="Duplicate" className="grid gap-3 sm:grid-cols-2">
                <input type="hidden" name="eventId" value={e.id} />
                <Field label="Name" name="name"><input id="dname" name="name" className="input" defaultValue={e.name} /></Field>
                <Field label="Preparation starts" name="prepStart" id="dup-prepStart"><input id="dup-prepStart" name="prepStart" type="datetime-local" required className="input" /></Field>
                <Field label="Event starts" name="startAt" id="dup-startAt"><input id="dup-startAt" name="startAt" type="datetime-local" required className="input" /></Field>
                <Field label="Event ends" name="endAt" id="dup-endAt"><input id="dup-endAt" name="endAt" type="datetime-local" required className="input" /></Field>
                <Field label="Equipment due back" name="returnDue" id="dup-returnDue"><input id="dup-returnDue" name="returnDue" type="datetime-local" required className="input" /></Field>
              </ActionForm>
            </div>
          </details>
          <details className="bg-panel border border-line rounded-lg">
            <summary className="px-4 py-3 font-semibold cursor-pointer text-bad">Cancel event</summary>
            <div className="p-4 border-t border-line">
              <p className="text-sm text-muted mb-3">Releases reservations that haven&apos;t been picked. Anything already picked or dispatched must still be returned.</p>
              <ActionForm action={cancelEventAction} submitLabel="Cancel event" submitClass="btn btn-danger">
                <input type="hidden" name="eventId" value={e.id} />
                <Field label="Reason" name="reason"><input id="reason" name="reason" required className="input" /></Field>
              </ActionForm>
            </div>
          </details>
        </>
      )}
    </div>
  );
}

async function KitList({ e, user, status, manage, extras }: { e: EventRow; user: Awaited<ReturnType<typeof pageUser>>; status: Awaited<ReturnType<typeof requirementStatus>>; manage: boolean; extras: Awaited<ReturnType<typeof eventExtras>> }) {
  const period = parseRange(e.period_text);
  const [lines, allocs, products, kits, templates, suggestions, fixed, venues] = await Promise.all([
    sql`SELECT r.id, r.quantity, r.source, r.source_kit_id, r.source_label, r.application_id, r.is_optional, r.notes, p.name, p.code, p.unit, p.allows_decimal
        FROM event_requirements r JOIN products p ON p.id = r.product_id WHERE r.event_id = ${e.id} ORDER BY r.created_at, p.name`,
    sql`SELECT a.id, a.product_id, a.quantity, a.status, a.qty_picked, x.asset_code, location_breadcrumb(a.pool_location_id) AS pool
        FROM allocations a LEFT JOIN assets x ON x.id = a.asset_id WHERE a.event_id = ${e.id} AND a.status <> 'released' ORDER BY a.created_at`,
    manage ? sql`SELECT id, name, code FROM products WHERE organisation_id = ${user.organisationId} AND NOT is_archived ORDER BY name` : Promise.resolve([]),
    manage ? sql`SELECT k.id, k.name, k.is_standard, s.name AS source_name,
          (SELECT count(*)::int FROM kit_components c WHERE c.kit_id = k.id) AS lines
        FROM kits k LEFT JOIN locations s ON s.id = k.source_site_id
        WHERE k.organisation_id = ${user.organisationId} AND NOT k.is_archived ORDER BY k.name` : Promise.resolve([]),
    manage ? sql`SELECT id, name FROM event_templates WHERE organisation_id = ${user.organisationId} AND NOT is_archived ORDER BY name` : Promise.resolve([]),
    // Accessories marked "suggest" or "optional extra" for items on this list that aren't on it yet.
    manage ? sql`SELECT pa.accessory_id, ap.name AS accessory_name, pa.mode, p.name AS for_name, sum(r.quantity) * pa.quantity AS quantity
        FROM event_requirements r JOIN product_accessories pa ON pa.product_id = r.product_id
        JOIN products p ON p.id = r.product_id JOIN products ap ON ap.id = pa.accessory_id
        WHERE r.event_id = ${e.id} AND pa.mode <> 'auto' AND NOT ap.is_archived
          AND NOT EXISTS (SELECT 1 FROM event_requirements x WHERE x.event_id = ${e.id} AND x.product_id = pa.accessory_id)
        GROUP BY pa.accessory_id, ap.name, pa.mode, p.name, pa.quantity ORDER BY pa.mode DESC, ap.name` : Promise.resolve([]),
    eventBuiltIn(sql, user, e.id),
    // Only asked when we don't know the venue: the places that have built-in kit.
    manage && !e.venue_site_id ? sql<{ id: string; name: string }[]>`SELECT s.id, s.name FROM locations s
        WHERE s.organisation_id = ${user.organisationId} AND s.type = 'site' AND NOT s.is_archived
          AND EXISTS (SELECT 1 FROM built_in_stock b JOIN locations l ON l.id = b.location_id WHERE l.site_id = s.id)
        ORDER BY s.sort_order, s.name` : Promise.resolve([]),
  ]);
  // Live availability + alternatives for each short line.
  const shortInfo = new Map<string, Awaited<ReturnType<typeof poolAvailability>>>();
  for (const s of status.filter((x) => x.shortage > 0)) shortInfo.set(s.productId, await poolAvailability(sql, user, s.productId, period));
  const freeAssets = new Map<string, { id: string; asset_code: string; pool: string; site_id: string; site_name: string }[]>();
  for (const s of status.filter((x) => x.shortage > 0 && x.trackingType === "serialised"))
    freeAssets.set(s.productId, await sql`
      SELECT a.id, a.asset_code, location_breadcrumb(a.home_location_id) AS pool, h.site_id, s.name AS site_name FROM assets a
      JOIN locations h ON h.id = a.home_location_id JOIN locations s ON s.id = h.site_id
      WHERE a.product_id = ${s.productId} AND a.retired_at IS NULL AND a.state NOT IN ('quarantined','missing')
        AND NOT EXISTS (SELECT 1 FROM built_in_stock b WHERE b.product_id = a.product_id AND b.location_id = a.home_location_id)
        AND NOT EXISTS (SELECT 1 FROM allocations x WHERE x.asset_id = a.id AND x.status <> 'released' AND x.period && ${e.period_text}::tstzrange)
      ORDER BY a.asset_code`);

  const canReserve = can(user, "reservations.manage", [e.site_id, e.venue_site_id]) && !["closed", "cancelled"].includes(e.status);

  // One entry per time a standard kit was added, so it can be taken off again in one tap.
  const applied = new Map<string, string[]>();
  for (const l of lines) {
    if (l.source !== "kit" || !l.source_kit_id || !l.application_id) continue;
    const apps = applied.get(l.source_kit_id) ?? [];
    if (!apps.includes(l.application_id)) applied.set(l.source_kit_id, [...apps, l.application_id]);
  }
  const editable = manage && !["returning", "reconciliation"].includes(e.status);
  const standard = kits.filter((k) => k.is_standard);

  return (
    <div className="grid gap-5">
      {standard.length > 0 && (
        <Panel title="Standard kits">
          <ul className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {standard.map((k) => {
              const apps = applied.get(k.id) ?? [];
              return (
                <li key={k.id} className="border border-line rounded-lg p-3">
                  <div className="font-semibold">{k.name}</div>
                  <div className="text-xs text-muted mb-2">{k.lines} {k.lines === 1 ? "line" : "lines"}{k.source_name ? `, from ${k.source_name}` : ""} · <Link href={`/kits/${k.id}`} className="underline">See or change</Link></div>
                  {apps.length ? (
                    <div className="flex flex-wrap items-center gap-2"><Badge tone="ok">On this list{apps.length > 1 ? ` ×${apps.length}` : ""}</Badge>
                      <ActionForm key="off" action={removeRequirementAction} submitLabel="Take it off" pendingLabel="Taking it off…" inline submitClass="btn btn-secondary">
                        <input type="hidden" name="eventId" value={e.id} /><input type="hidden" name="applicationId" value={apps[apps.length - 1]} />
                      </ActionForm></div>
                  ) : (
                    <ActionForm key="on" action={addRequirementAction} submitLabel="Add to this event" pendingLabel="Adding…" inline>
                      <input type="hidden" name="eventId" value={e.id} /><input type="hidden" name="kind" value="kit" />
                      <input type="hidden" name="ref" value={k.id} /><input type="hidden" name="quantity" value="1" />
                    </ActionForm>
                  )}
                </li>
              );
            })}
          </ul>
        </Panel>
      )}

      {venues.length > 0 && (
        <Panel title="Where is it?">
          <p className="text-sm text-muted mb-2">Choose the venue and the kit built in there is included for you.</p>
          <div className="flex flex-wrap gap-2">{venues.map((v) => (
            <ActionForm key={v.id} action={setVenueAction} submitLabel={v.name} inline submitClass="btn btn-secondary">
              <input type="hidden" name="eventId" value={e.id} /><input type="hidden" name="venueSiteId" value={v.id} />
            </ActionForm>))}</div>
        </Panel>
      )}

      {fixed.length > 0 && (
        <details className="bg-panel border border-line rounded-xl">
          <summary className="px-4 py-3 cursor-pointer"><span className="font-semibold">Already at {e.venue_site_name}: {fixed.length} built-in {fixed.length === 1 ? "item" : "items"}</span>
            <span className="block text-sm text-muted">Included automatically. Nothing to reserve, pick or bring back.</span>
            {fixed.some((f) => f.unavailable > 0) && <span className="block mt-1"><Badge tone="warn">Some of it isn&apos;t working or in place</Badge></span>}</summary>
          <ul className="px-4 pb-3 text-sm divide-y divide-line border-t border-line">{fixed.map((f) => (
            <li key={f.productId} className="py-2 flex flex-wrap justify-between gap-2"><Link href={`/inventory/${f.productId}`} className="hover:underline">{f.name}</Link>
              <span className="inline-flex gap-2 items-center">{f.unavailable > 0 && <Badge tone="warn">{fmtQty(f.unavailable)} unavailable</Badge>}<span className="tabular-nums">{fmtQty(f.quantity, f.unit)}</span></span></li>))}
          </ul>
        </details>
      )}

      <Panel title={`On this event's list${lines.length ? ` (${lines.length})` : ""}`}>
        {lines.length ? (
          <ul className="-my-2 divide-y divide-line">{lines.map((l) => (
            <li key={l.id} className="py-2.5 flex flex-wrap items-center gap-x-4 gap-y-2">
              <div className="min-w-44 flex-1">
                <div className="font-medium">{l.name} {l.is_optional && <Badge tone="off">Optional</Badge>}</div>
                <div className="text-xs text-muted">{l.source_label ?? "Added directly"}{l.notes ? ` · ${l.notes}` : ""}</div>
              </div>
              {editable ? (
                <div className="flex items-start gap-3">
                  <QuantityStepper eventId={e.id} requirementId={l.id} name={l.name} quantity={Number(l.quantity)} decimals={l.allows_decimal} />
                  <ActionForm action={removeRequirementAction} submitLabel="Remove" pendingLabel="Removing…" inline submitClass="btn btn-secondary !px-3">
                    <input type="hidden" name="eventId" value={e.id} /><input type="hidden" name="requirementId" value={l.id} />
                  </ActionForm>
                </div>
              ) : <span className="tabular-nums">{fmtQty(l.quantity, l.unit)}</span>}
            </li>
          ))}</ul>
        ) : <Empty>Nothing yet. Add a kit or an item.</Empty>}
      </Panel>

      {(editable || extras.length > 0) && <ExtraItems eventId={e.id} user={user} extras={extras} editable={editable} />}

      <Panel title="Kit list: required vs reserved" actions={canReserve && status.some((s) => s.shortage > 0) ? (
        <ActionForm action={autoAllocateAction} submitLabel={`Reserve from ${e.site_name ?? "available stock"}`} pendingLabel="Checking availability…" inline submitClass="btn btn-secondary">
          <input type="hidden" name="eventId" value={e.id} />
        </ActionForm>) : undefined}>
        {status.length ? (
          <div className="overflow-x-auto -m-4"><table className="tbl">
            <thead><tr><th>Equipment</th><th>Needed by</th><th className="num">Required</th><th className="num">Reserved</th><th className="num">Short</th><th>Availability</th></tr></thead>
            <tbody>
              {status.map((s) => {
                const pools = shortInfo.get(s.productId);
                // Enough free where this event gets its kit: the Reserve button will cover it, so don't call it a problem.
                const nearby = (pools ?? []).filter((p) => !p.builtIn && (!e.site_id || p.siteId === e.site_id || p.siteId === e.venue_site_id)).reduce((a, p) => a + p.free, 0);
                const ready = nearby >= s.shortage;
                return (
                  <tr key={s.productId}>
                    <td><Link href={`/inventory/${s.productId}`} className="font-medium hover:underline">{s.productName}</Link><div className="text-xs font-mono text-muted">{s.productCode}</div></td>
                    <td className="text-xs">{s.sources.map((x, i) => <div key={i}>{x.label}: {fmtQty(x.quantity)}</div>)}</td>
                    <td className="num">{fmtQty(s.required)}</td>
                    <td className="num">{fmtQty(s.allocated)}{s.builtIn > 0 && <div className="text-xs text-muted whitespace-nowrap">+ {fmtQty(s.builtIn)} built in</div>}</td>
                    <td className="num">{s.shortage ? <span className="text-bad font-semibold">{fmtQty(s.shortage)}</span> : "—"}</td>
                    <td className="text-xs">
                      {s.shortage === 0 ? <Badge tone="ok">{s.builtIn >= s.required && s.required > 0 ? "Already there" : "Reserved"}</Badge> : (
                        <details open={!ready}>
                          <summary className="cursor-pointer whitespace-nowrap py-1">{ready ? <Badge tone="info">Free to reserve</Badge> : <Badge tone="bad">Short {fmtQty(s.shortage)}</Badge>}</summary>
                          <div className="space-y-1 mt-1">
                          {pools?.filter((p) => p.free > 0 && !p.builtIn).map((p) => {
                            const other = !!e.site_id && p.siteId !== e.site_id && p.siteId !== e.venue_site_id;
                            return canReserve && s.trackingType !== "serialised" ? (
                              <ActionForm key={p.poolLocationId} action={reservePoolAction} submitLabel={`Reserve ${fmtQty(Math.min(p.free, s.shortage))}`} inline submitClass="btn btn-secondary !min-h-8 !py-1 !text-xs">
                                <input type="hidden" name="eventId" value={e.id} /><input type="hidden" name="productId" value={s.productId} />
                                <input type="hidden" name="poolLocationId" value={p.poolLocationId} /><input type="hidden" name="quantity" value={Math.min(p.free, s.shortage)} />
                                <span>{fmtQty(p.free)} free at {p.poolLocationName}</span>
                                {other && (<><input type="hidden" name="otherSite" value="1" /><label className="inline-flex gap-1 items-center text-warn"><input type="checkbox" name="confirmOtherSite" /> collect from {p.siteName}</label></>)}
                              </ActionForm>
                            ) : <div key={p.poolLocationId}>{fmtQty(p.free)} free at {p.poolLocationName}</div>;
                          })}
                          {canReserve && freeAssets.get(s.productId)?.map((a) => (
                            <ActionForm key={a.id} action={reservePoolAction} submitLabel={`Reserve ${a.asset_code}`} inline submitClass="btn btn-secondary !min-h-8 !py-1 !text-xs">
                              <input type="hidden" name="eventId" value={e.id} /><input type="hidden" name="assetId" value={a.id} />
                              <span className="text-muted">{a.pool}</span>
                              {!!e.site_id && a.site_id !== e.site_id && a.site_id !== e.venue_site_id && (<><input type="hidden" name="otherSite" value="1" /><label className="inline-flex gap-1 items-center text-warn"><input type="checkbox" name="confirmOtherSite" /> collect from {a.site_name}</label></>)}
                            </ActionForm>
                          ))}
                          {(!pools || pools.every((p) => p.free <= 0 || p.builtIn)) && !freeAssets.get(s.productId)?.length && <div className="text-bad">None free anywhere for this period</div>}
                          </div>
                        </details>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table></div>
        ) : <Empty>No equipment yet. Add items, kits or a template below.</Empty>}
      </Panel>

      {manage && suggestions.length > 0 && (
        <Panel title="Suggested accessories">
          <ul className="text-sm divide-y divide-line">{suggestions.map((x) => (
            <li key={x.accessory_id + x.for_name} className="py-1.5">
              <ActionForm action={addRequirementAction} submitLabel={`Add ${fmtQty(x.quantity)}`} pendingLabel="Adding…" inline submitClass="btn btn-secondary !min-h-8 !py-1 !text-xs">
                <input type="hidden" name="eventId" value={e.id} /><input type="hidden" name="kind" value="product" />
                <input type="hidden" name="ref" value={x.accessory_id} /><input type="hidden" name="quantity" value={Number(x.quantity)} />
                <input type="hidden" name="notes" value={`Accessory for ${x.for_name}`} />
                <span>{x.accessory_name} <span className="text-muted">for {x.for_name}</span> {x.mode === "optional" && <Badge tone="off">Optional extra</Badge>}</span>
              </ActionForm>
            </li>))}</ul>
        </Panel>
      )}

      {manage && (
        <Panel title="Add to kit list">
          <div className="grid gap-4 lg:grid-cols-3">
            <ActionForm action={addRequirementAction} submitLabel="Add item" resetOnSuccess className="grid gap-2">
              <input type="hidden" name="eventId" value={e.id} /><input type="hidden" name="kind" value="product" />
              <Field label="Equipment" name="ref" id="ref-p"><select id="ref-p" name="ref" className="input" required><option value="">Choose…</option>{products.map((p) => <option key={p.id} value={p.id}>{p.name} ({p.code})</option>)}</select></Field>
              <Field label="Quantity" name="quantity" id="qty-p"><input id="qty-p" name="quantity" type="number" min="0" step="any" defaultValue={1} className="input" /></Field>
            </ActionForm>
            <ActionForm action={addRequirementAction} submitLabel="Insert kit" resetOnSuccess className="grid gap-2">
              <input type="hidden" name="eventId" value={e.id} /><input type="hidden" name="kind" value="kit" />
              <Field label="Reusable kit" name="ref" id="ref-k"><select id="ref-k" name="ref" className="input" required><option value="">{kits.length ? "Choose…" : "No kits yet"}</option>{kits.map((k) => <option key={k.id} value={k.id}>{k.name}</option>)}</select></Field>
              <Field label="How many kits" name="quantity" id="qty-k"><input id="qty-k" name="quantity" type="number" min="1" step="1" defaultValue={1} className="input" /></Field>
            </ActionForm>
            <ActionForm action={addRequirementAction} submitLabel="Apply template" resetOnSuccess className="grid gap-2">
              <input type="hidden" name="eventId" value={e.id} /><input type="hidden" name="kind" value="template" />
              <Field label="Event template" name="ref" id="ref-t" hint="Adds a snapshot; later template edits won't change this event."><select id="ref-t" name="ref" className="input" required><option value="">{templates.length ? "Choose…" : "No templates yet"}</option>{templates.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}</select></Field>
            </ActionForm>
          </div>
        </Panel>
      )}

      <Panel title="Reservations">
        {allocs.length ? (
          <div className="overflow-x-auto -m-4"><table className="tbl">
            <thead><tr><th>Equipment</th><th>Asset</th><th className="num">Qty</th><th>From (home location)</th><th>Status</th>{canReserve && <th></th>}</tr></thead>
            <tbody>{allocs.map((a) => (
              <tr key={a.id}><td>{status.find((s) => s.productId === a.product_id)?.productName}</td><td className="font-mono">{a.asset_code ?? "—"}</td>
                <td className="num">{fmtQty(a.quantity)}</td><td>{a.pool}</td><td><Badge tone={a.status === "confirmed" ? "info" : "warn"}>{a.status}</Badge></td>
                {canReserve && <td className="text-right">{Number(a.qty_picked) === 0 && (
                  <ActionForm action={releaseAllocationAction} submitLabel="Release" inline submitClass="btn btn-secondary !min-h-8 !py-1 !text-xs">
                    <input type="hidden" name="eventId" value={e.id} /><input type="hidden" name="allocationId" value={a.id} />
                  </ActionForm>)}</td>}
              </tr>
            ))}</tbody>
          </table></div>
        ) : <Empty>Nothing reserved yet.</Empty>}
      </Panel>

      {manage && ["draft", "requirements_ready", "confirmed"].includes(e.status) && (
        <Panel title={e.status === "confirmed" ? "Re-confirm" : "Confirm event"}>
          <p className="text-sm text-muted mb-2">Confirming reserves everything available from the event&apos;s site. If anything is still short, the event stays unconfirmed unless an authorised person records why it&apos;s acceptable.</p>
          <ActionForm action={confirmEventAction} submitLabel="Confirm and reserve" pendingLabel="Reserving…">
            <input type="hidden" name="eventId" value={e.id} />
            {totals(status) > 0 && can(user, "reservations.override_shortage", [e.site_id, e.venue_site_id]) && (
              <Field label="Confirm anyway, acknowledging shortages (optional)" name="acknowledgement" hint="Only fill this in if you accept going ahead short. It stays visible on the event.">
                <input id="acknowledgement" name="acknowledgement" className="input" />
              </Field>
            )}
          </ActionForm>
        </Panel>
      )}
    </div>
  );
}

const totals = (s: { shortage: number }[]) => s.reduce((a, x) => a + x.shortage, 0);

async function History({ eventId }: { eventId: string }) {
  const rows = await sql`SELECT l.occurred_at, l.action, l.summary, u.display_name FROM audit_log l LEFT JOIN users u ON u.id = l.user_id
                         WHERE l.entity_type = 'event' AND l.entity_id = ${eventId} ORDER BY l.occurred_at DESC LIMIT 200`;
  return (
    <Panel title="Event history">
      {rows.length ? (
        <div className="overflow-x-auto -m-4"><table className="tbl"><thead><tr><th>When</th><th>Who</th><th>What</th></tr></thead>
          <tbody>{rows.map((r, i) => <tr key={i}><td className="whitespace-nowrap">{fmtDateTime(r.occurred_at)}</td><td>{r.display_name ?? "System"}</td><td>{r.summary}</td></tr>)}</tbody></table></div>
      ) : <Empty>No history yet.</Empty>}
    </Panel>
  );
}

async function EventIssues({ eventId }: { eventId: string }) {
  const rows = await sql<IssueListRow[]>`SELECT ${sql.unsafe(ISSUE_LIST_SQL_COLUMNS)} FROM ${sql.unsafe(ISSUE_LIST_SQL_FROM)}
    WHERE i.event_id = ${eventId} ORDER BY (i.status IN ('resolved','written_off')), i.reported_at DESC`;
  return (
    <Panel title={`Issues (${rows.filter((r) => !["resolved", "written_off"].includes(r.status)).length} open)`}>
      <IssueList rows={rows} empty="No problems reported for this event. On the pick list, tap an item's name and then “Report a problem”, or return items as damaged." />
    </Panel>
  );
}
