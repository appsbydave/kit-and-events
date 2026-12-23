import { randomUUID } from "node:crypto";
import Link from "next/link";
import { ActionForm, Field } from "@/components/ActionForm";
import { Badge, Empty, PageHeader, Panel, type Tone } from "@/components/ui";
import { fmtDate, fmtDateTime, fmtQty } from "@/lib/format";
import { pageUser } from "@/server/auth/page";
import { can } from "@/server/auth/session";
import { sql } from "@/server/db";
import { listLocations } from "@/server/services/locations";
import { TRANSFER_STATUS_LABELS } from "@/server/services/transfers";
import { planTransferAction, transferStepAction } from "./actions";

export const metadata = { title: "Transfers" };
const TONE: Record<string, Tone> = { planned: "off", in_transit: "info", received: "warn", put_away: "ok", cancelled: "off" };
const small = "btn btn-secondary !min-h-8 !py-1 !text-xs";

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- raw SQL rows; fields documented in db/migrations/0007
type Row = Record<string, any>;

export default async function TransfersPage({ searchParams }: PageProps<"/transfers">) {
  const user = await pageUser("catalogue.view");
  const sp = await searchParams;
  const manage = can(user, "transfers.manage");
  const productId = typeof sp.product === "string" && /^[0-9a-f-]{36}$/.test(sp.product) ? sp.product : null;
  const [rows, products, locations, users] = await Promise.all([
    sql<Row[]>`SELECT t.*, f.site_id AS from_site, d.site_id AS to_site, p.name AS product_name, p.unit, x.asset_code, location_breadcrumb(t.from_location_id) AS from_crumb,
                 location_breadcrumb(t.to_location_id) AS to_crumb, u.display_name AS responsible
               FROM transfers t JOIN locations f ON f.id = t.from_location_id JOIN locations d ON d.id = t.to_location_id JOIN products p ON p.id = t.product_id LEFT JOIN assets x ON x.id = t.asset_id LEFT JOIN users u ON u.id = t.responsible_id
               WHERE t.organisation_id = ${user.organisationId}
                 AND (t.status IN ('planned','in_transit','received') OR coalesce(t.put_away_at, t.cancelled_at) > now() - interval '60 days')
               ORDER BY (t.status IN ('put_away','cancelled')), t.created_at DESC`,
    manage ? sql<{ id: string; name: string }[]>`SELECT id, name FROM products WHERE organisation_id = ${user.organisationId} AND NOT is_archived ORDER BY lower(name)` : Promise.resolve([]),
    listLocations(user),
    sql<{ id: string; display_name: string }[]>`SELECT id, display_name FROM users WHERE organisation_id = ${user.organisationId} AND is_active AND email NOT LIKE '%@system.invalid' ORDER BY display_name`,
  ]);
  let choices: { value: string; label: string }[] = [];
  let tracking: string | null = null;
  if (manage && productId) {
    const [p] = await sql`SELECT tracking_type FROM products WHERE id = ${productId} AND organisation_id = ${user.organisationId}`;
    tracking = p?.tracking_type ?? null;
    choices = tracking === "serialised"
      ? (await sql`SELECT id, asset_code, location_breadcrumb(current_location_id) AS cur FROM assets WHERE product_id = ${productId} AND state = 'stored' AND retired_at IS NULL ORDER BY asset_code`)
          .map((a) => ({ value: `asset:${a.id}`, label: `${a.asset_code} (at ${a.cur})` }))
      : (await sql`SELECT home_location_id, current_location_id, quantity, location_breadcrumb(current_location_id) AS cur, location_breadcrumb(home_location_id) AS home
                   FROM stock_balances WHERE product_id = ${productId} AND state = 'stored' AND custody_event_id IS NULL AND quantity > 0 ORDER BY 4`)
          .map((b) => ({ value: `pool:${b.home_location_id}|${b.current_location_id}`, label: `${fmtQty(b.quantity)} at ${b.cur}${b.cur !== b.home ? ` (home: ${b.home})` : ""}` }));
  }
  const dest = locations.filter((l) => !l.is_archived);
  const open = rows.filter((r) => ["planned", "in_transit", "received"].includes(r.status));

  return (
    <>
      <PageHeader title="Transfers" subtitle="Move equipment between sites or stores. While in transit it isn't available anywhere. Temporary moves keep the home location; permanent moves change it when put away." />
      <div className="grid gap-5 lg:grid-cols-[2fr_1fr] items-start">
        <Panel title={`Transfers (${open.length} open)`}>
          {rows.length ? (
            <div className="overflow-x-auto -m-4"><table className="tbl">
              <thead><tr><th>Transfer</th><th>What</th><th>From → to</th><th>Status</th>{manage && <th className="no-print">Next step</th>}</tr></thead>
              <tbody>{rows.map((t) => (
                <tr key={t.id}>
                  <td className="font-mono text-sm">{t.reference}{t.permanent && <div><Badge tone="warn">Permanent</Badge></div>}</td>
                  <td><Link href={`/inventory/${t.product_id}`} className="underline">{t.product_name}</Link>
                    <div className="text-xs text-muted">{t.asset_code ? <span className="font-mono">{t.asset_code}</span> : fmtQty(t.quantity, t.unit)}{t.responsible ? ` · ${t.responsible}` : ""}</div></td>
                  <td className="text-sm">{t.from_crumb}<br />→ {t.to_crumb}{t.expected_arrival && <div className="text-xs text-muted">Expected {fmtDate(t.expected_arrival)}</div>}</td>
                  <td><Badge tone={TONE[t.status]}>{TRANSFER_STATUS_LABELS[t.status]}</Badge>
                    <div className="text-xs text-muted">{t.put_away_at ? fmtDateTime(t.put_away_at) : t.received_at ? fmtDateTime(t.received_at) : t.dispatched_at ? fmtDateTime(t.dispatched_at) : ""}</div></td>
                  {manage && (
                    <td className="no-print">
                      {t.status === "planned" && can(user, "transfers.manage", t.from_site) && (<div className="grid gap-1.5">
                        <ActionForm action={transferStepAction} submitLabel="Send" pendingLabel="…" inline submitClass={small}>
                          <input type="hidden" name="transferId" value={t.id} /><input type="hidden" name="step" value="dispatch" /><input type="hidden" name="idem" value={randomUUID()} />
                        </ActionForm>
                        <details className="text-xs"><summary className="cursor-pointer underline">Cancel</summary>
                          <ActionForm action={transferStepAction} submitLabel="Cancel transfer" pendingLabel="…" inline submitClass={small}>
                            <input type="hidden" name="transferId" value={t.id} /><input type="hidden" name="step" value="cancel" />
                            <input name="reason" required placeholder="Why" aria-label="Why cancelled" className="input !min-h-8 !py-1 text-xs" />
                          </ActionForm></details></div>)}
                      {t.status === "in_transit" && can(user, "transfers.manage", t.to_site) && (
                        <ActionForm action={transferStepAction} submitLabel="Received" pendingLabel="…" inline submitClass={small}>
                          <input type="hidden" name="transferId" value={t.id} /><input type="hidden" name="step" value="receive" /><input type="hidden" name="idem" value={randomUUID()} />
                        </ActionForm>)}
                      {t.status === "received" && can(user, "transfers.manage", t.to_site) && (
                        <ActionForm action={transferStepAction} submitLabel="Put away" pendingLabel="…" inline submitClass={small}>
                          <input type="hidden" name="transferId" value={t.id} /><input type="hidden" name="step" value="putaway" /><input type="hidden" name="idem" value={randomUUID()} />
                          <select name="locationId" aria-label="Put away at" defaultValue={t.to_location_id} className="input !w-auto max-w-48 !min-h-8 !py-1 text-xs">
                            {dest.filter((l) => l.id === t.to_location_id || l.crumb.startsWith(t.to_crumb + " → ")).map((l) => <option key={l.id} value={l.id}>{l.crumb}</option>)}
                          </select>
                        </ActionForm>)}
                    </td>
                  )}
                </tr>
              ))}</tbody>
            </table></div>
          ) : <Empty>No transfers yet.</Empty>}
        </Panel>
        {manage && (
          <Panel title="Plan a transfer" className="no-print">
            <form action="/transfers" className="flex gap-2 items-end mb-3">
              <div className="field flex-1"><label htmlFor="product">Equipment</label>
                <select id="product" name="product" defaultValue={productId ?? ""} className="input"><option value="">Choose…</option>
                  {products.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select></div>
              <button className="btn btn-secondary">Next</button>
            </form>
            {productId && (choices.length ? (
              <ActionForm action={planTransferAction} submitLabel="Plan transfer" className="grid gap-3" resetOnSuccess>
                <input type="hidden" name="productId" value={productId} />
                <Field label={tracking === "serialised" ? "Which asset" : "Which stock"} name="stock">
                  <select id="stock" name="stock" className="input">{choices.map((c) => <option key={c.value} value={c.value}>{c.label}</option>)}</select></Field>
                {tracking !== "serialised" && <Field label="Quantity" name="quantity"><input id="quantity" name="quantity" type="number" min="0" step="any" required className="input" /></Field>}
                <Field label="To" name="toLocationId"><select id="toLocationId" name="toLocationId" required className="input"><option value="">Choose…</option>
                  {dest.map((l) => <option key={l.id} value={l.id}>{l.crumb}</option>)}</select></Field>
                <label className="flex items-center gap-2 text-sm"><input type="checkbox" name="permanent" /> Permanent move (its home becomes the destination)</label>
                <div className="grid grid-cols-2 gap-3">
                  <Field label="Requested for" name="requestedDate"><input id="requestedDate" name="requestedDate" type="date" className="input" /></Field>
                  <Field label="Expected arrival" name="expectedArrival"><input id="expectedArrival" name="expectedArrival" type="date" className="input" /></Field>
                </div>
                <Field label="Responsible" name="responsibleId"><select id="responsibleId" name="responsibleId" className="input"><option value="">Nobody yet</option>
                  {users.map((u) => <option key={u.id} value={u.id}>{u.display_name}</option>)}</select></Field>
                <Field label="Notes" name="notes"><input id="notes" name="notes" className="input" /></Field>
              </ActionForm>
            ) : <p className="text-sm text-muted">None of this equipment is in store to move.</p>)}
          </Panel>
        )}
      </div>
    </>
  );
}
