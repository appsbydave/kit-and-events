import { randomUUID } from "node:crypto";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ActionForm, Field } from "@/components/ActionForm";
import { PrintLabelButton } from "@/components/PrintLabelButton";
import { ProductFields } from "@/components/ProductFields";
import { Badge, Empty, PageHeader, Panel, STATE_LABEL } from "@/components/ui";
import { fmtDateTime, fmtQty } from "@/lib/format";
import { pageUser } from "@/server/auth/page";
import { can } from "@/server/auth/session";
import { sql } from "@/server/db";
import { listCategories } from "@/server/services/catalogue";
import { listLocations } from "@/server/services/locations";
import { poolAvailability } from "@/server/services/reservations";
import { IssueList, ISSUE_LIST_SQL_COLUMNS, ISSUE_LIST_SQL_FROM, type IssueListRow } from "../../issues/IssueList";
import { ReportForm } from "../../issues/ReportForm";
import { correctionAction, intakeAction, relocateAction, removeAccessoryAction, setAccessoryAction, updateProductAction } from "../actions";

const ACCESSORY_LABEL: Record<string, string> = { auto: "Always add", suggest: "Suggest", optional: "Optional extra" };

const MOVEMENT_LABEL: Record<string, string> = {
  intake: "New stock", correction: "Stock correction", relocate: "Moved", home_change: "Home location changed",
  pick: "Picked", unpick: "Un-picked", dispatch: "Dispatched", return: "Returned", inspect: "Inspected",
  put_away: "Put away", consume: "Consumed", mark_missing: "Marked missing", found: "Found", quarantine: "Quarantined",
  release: "Returned to service", transfer_dispatch: "Transfer sent", transfer_receive: "Transfer received",
  write_off: "Written off", dispose: "Disposed",
};

export default async function ProductPage({ params }: PageProps<"/inventory/[id]">) {
  const user = await pageUser("catalogue.view");
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/.test(id)) notFound();
  const [p] = await sql`SELECT p.*, c.name AS category FROM products p LEFT JOIN categories c ON c.id = p.category_id
                        WHERE p.id = ${id} AND p.organisation_id = ${user.organisationId}`;
  if (!p) notFound();
  const financial = can(user, "catalogue.view_financial");
  const now = new Date();
  const [pools, assets, balances, bookings, history, locations, cats, kits, accessories, allProducts, issues] = await Promise.all([
    poolAvailability(sql, user, id, { start: now, end: new Date(now.getTime() + 60_000) }),
    p.tracking_type === "serialised"
      ? sql`SELECT a.*, location_breadcrumb(a.home_location_id) AS home_crumb, location_breadcrumb(a.current_location_id) AS current_crumb, e.name AS event_name
            FROM assets a LEFT JOIN events e ON e.id = a.custody_event_id WHERE a.product_id = ${id} AND a.retired_at IS NULL ORDER BY a.asset_code`
      : Promise.resolve([]),
    p.tracking_type !== "serialised"
      ? sql`SELECT b.*, location_breadcrumb(b.home_location_id) AS home_crumb, location_breadcrumb(b.current_location_id) AS current_crumb, e.name AS event_name
            FROM stock_balances b LEFT JOIN events e ON e.id = b.custody_event_id WHERE b.product_id = ${id} ORDER BY location_route_key(b.home_location_id), b.state`
      : Promise.resolve([]),
    sql`SELECT a.quantity, a.status, lower(a.period) AS from_t, upper(a.period) AS to_t, e.id AS event_id, e.name, e.reference, x.asset_code
        FROM allocations a JOIN events e ON e.id = a.event_id LEFT JOIN assets x ON x.id = a.asset_id
        WHERE a.product_id = ${id} AND a.status <> 'released' AND upper(a.period) > now() ORDER BY lower(a.period) LIMIT 50`,
    sql`SELECT m.*, u.display_name, x.asset_code, e.name AS event_name,
               location_breadcrumb(m.from_location_id) AS from_crumb, location_breadcrumb(m.to_location_id) AS to_crumb
        FROM inventory_movements m JOIN users u ON u.id = m.user_id LEFT JOIN assets x ON x.id = m.asset_id LEFT JOIN events e ON e.id = m.event_id
        WHERE m.product_id = ${id} ORDER BY m.occurred_at DESC, m.created_at DESC LIMIT 100`,
    listLocations(user),
    listCategories(user),
    sql`SELECT DISTINCT k.id, k.name FROM kit_components kc JOIN kits k ON k.id = kc.kit_id WHERE kc.product_id = ${id} ORDER BY k.name`,
    sql`SELECT pa.accessory_id, pa.quantity, pa.mode, p.name FROM product_accessories pa JOIN products p ON p.id = pa.accessory_id
        WHERE pa.product_id = ${id} ORDER BY p.name`,
    can(user, "catalogue.manage")
      ? sql`SELECT id, name, code FROM products WHERE organisation_id = ${user.organisationId} AND NOT is_archived ORDER BY lower(name)`
      : Promise.resolve([]),
    sql<IssueListRow[]>`SELECT ${sql.unsafe(ISSUE_LIST_SQL_COLUMNS)} FROM ${sql.unsafe(ISSUE_LIST_SQL_FROM)} WHERE i.product_id = ${id}
      ORDER BY (i.status IN ('resolved','written_off')), i.reported_at DESC LIMIT 50`,
  ]);
  const issueChoices = p.tracking_type === "serialised"
    ? assets.filter((a) => !["quarantined", "missing"].includes(a.state)).map((a) => ({ value: `asset:${a.id}`, label: `${a.asset_code} (${STATE_LABEL[a.state].label}${a.current_crumb ? `, ${a.current_crumb}` : ""})` }))
    : balances.filter((b) => b.state === "stored").map((b) => ({ value: `pool:${b.home_location_id}|${b.current_location_id}`, label: `${fmtQty(b.quantity, p.unit)} at ${b.current_crumb} (home: ${b.home_crumb})` }));
  const totalCap = pools.reduce((a, x) => a + x.capacity, 0);
  const totalReady = pools.reduce((a, x) => a + x.readyNow, 0);
  const owned = p.tracking_type === "serialised" ? assets.length : balances.reduce((a, b) => a + Number(b.quantity), 0);

  return (
    <>
      <PageHeader
        title={p.name}
        subtitle={<>{p.code} · {p.category ?? "Uncategorised"} · {p.tracking_type === "serialised" ? "Individually tracked" : p.tracking_type === "bulk" ? "Quantity-based" : "Consumable"}{p.manufacturer ? ` · ${p.manufacturer} ${p.model ?? ""}` : ""}</>}
        actions={<PrintLabelButton targets={[{ kind: "product", id }]} />}
      />
      <div className="grid gap-5">
        <div className="grid gap-3 grid-cols-2 sm:grid-cols-4">
          {[
            ["Owned (incl. damaged/missing)", fmtQty(owned, p.unit)],
            ["Serviceable", fmtQty(totalCap, p.unit)],
            ["Ready in home location now", fmtQty(totalReady, p.unit)],
            ["Upcoming bookings", String(bookings.length)],
          ].map(([k, v]) => (
            <div key={k} className="bg-panel border border-line rounded-lg p-3"><div className="text-xs text-muted">{k}</div><div className="text-lg font-semibold">{v}</div></div>
          ))}
        </div>
        {p.handling_instructions && <p className="text-sm bg-warn-bg text-warn rounded p-2"><strong>Handling:</strong> {p.handling_instructions}</p>}

        <Panel title="Stock by home location">
          {pools.length ? (
            <div className="overflow-x-auto -m-4"><table className="tbl">
              <thead><tr><th>Home location</th><th className="num">Owned (excl. damaged/missing)</th><th className="num">Ready now</th><th className="num">Out / awaiting / misplaced</th></tr></thead>
              <tbody>{pools.map((x) => (
                <tr key={x.poolLocationId}><td>{x.poolLocationName} {x.builtIn && <Badge tone="info">Built in</Badge>}</td><td className="num">{fmtQty(x.capacity)}</td><td className="num">{fmtQty(x.readyNow)}</td><td className="num">{x.atRisk ? fmtQty(x.atRisk) : "—"}</td></tr>
              ))}</tbody>
            </table></div>
          ) : <Empty>No stock recorded yet.</Empty>}
        </Panel>

        {p.tracking_type === "serialised" ? (
          <Panel title={`Individual assets (${assets.length})`} actions={assets.length > 0 ? <Link href={`/labels?kind=assets&product=${id}`} className="text-sm underline no-print">Print all labels</Link> : undefined}>
            {assets.length ? (
              <div className="overflow-x-auto -m-4"><table className="tbl">
                <thead><tr><th>Asset tag</th><th>Serial</th><th>Status</th><th>Home location</th><th>Current location</th>{financial && <th className="num">Purchase £</th>}<th className="no-print"><span className="sr-only">Label</span></th></tr></thead>
                <tbody>{assets.map((a) => (
                  <tr key={a.id}>
                    <td className="font-mono">{a.asset_code}</td><td>{a.serial_number ?? "—"}</td>
                    <td className="space-x-1"><Badge tone={STATE_LABEL[a.state].tone}>{STATE_LABEL[a.state].label}</Badge>
                      {a.condition !== "good" && <Badge tone="bad">{a.condition}</Badge>}
                      {a.state === "stored" && a.current_location_id !== a.home_location_id && <Badge tone="warn">Not in home location</Badge>}</td>
                    <td>{a.home_crumb}</td><td>{a.current_crumb ?? (a.event_name ? `At event: ${a.event_name}` : "—")}</td>
                    {financial && <td className="num">{a.purchase_value ?? "—"}</td>}
                    <td className="no-print"><PrintLabelButton targets={[{ kind: "asset", id: a.id }]} className="btn btn-secondary !min-h-8 !py-1 !text-xs" /></td>
                  </tr>
                ))}</tbody>
              </table></div>
            ) : <Empty>No assets registered.</Empty>}
          </Panel>
        ) : (
          <Panel title="Where the stock is now">
            {balances.length ? (
              <div className="overflow-x-auto -m-4"><table className="tbl">
                <thead><tr><th>Home location</th><th>Status</th><th>Current location</th><th className="num">Qty</th></tr></thead>
                <tbody>{balances.map((b) => (
                  <tr key={b.id}><td>{b.home_crumb}</td>
                    <td className="space-x-1"><Badge tone={STATE_LABEL[b.state].tone}>{STATE_LABEL[b.state].label}</Badge>
                      {b.state === "stored" && b.current_location_id !== b.home_location_id && <Badge tone="warn">Not in home location</Badge>}</td>
                    <td>{b.current_crumb ?? (b.event_name ? `At event: ${b.event_name}` : "—")}</td><td className="num">{fmtQty(b.quantity, p.unit)}</td></tr>
                ))}</tbody>
              </table></div>
            ) : <Empty>No stock recorded yet.</Empty>}
          </Panel>
        )}

        <Panel title="Upcoming bookings">
          {bookings.length ? (
            <div className="overflow-x-auto -m-4"><table className="tbl">
              <thead><tr><th>Event</th><th>Reserved from</th><th>Reserved until</th><th className="num">Qty</th><th>Asset</th><th>Status</th></tr></thead>
              <tbody>{bookings.map((b, i) => (
                <tr key={i}><td><Link className="hover:underline" href={`/events/${b.event_id}`}>{b.reference} {b.name}</Link></td>
                  <td>{fmtDateTime(b.from_t)}</td><td>{fmtDateTime(b.to_t)}</td><td className="num">{fmtQty(b.quantity)}</td><td className="font-mono">{b.asset_code ?? "—"}</td>
                  <td><Badge tone={b.status === "confirmed" ? "info" : "warn"}>{b.status}</Badge></td></tr>
              ))}</tbody>
            </table></div>
          ) : <Empty>No upcoming bookings.</Empty>}
        </Panel>

        {kits.length > 0 && (
          <Panel title="Included in kits"><p className="text-sm">{kits.map((k, i) => <span key={k.id}>{i > 0 && ", "}<Link href={`/kits/${k.id}`} className="hover:underline">{k.name}</Link></span>)}</p></Panel>
        )}

        {(accessories.length > 0 || can(user, "catalogue.manage")) && (
          <Panel title="Accessories">
            {accessories.length ? (
              <ul className="text-sm divide-y divide-line mb-3">{accessories.map((a) => (
                <li key={a.accessory_id} className="py-1.5 flex flex-wrap items-center justify-between gap-2">
                  <span><Link href={`/inventory/${a.accessory_id}`} className="hover:underline">{a.name}</Link> ×{fmtQty(a.quantity)}{" "}
                    <Badge tone={a.mode === "auto" ? "info" : "off"}>{ACCESSORY_LABEL[a.mode]}</Badge></span>
                  {can(user, "catalogue.manage") && (
                    <ActionForm action={removeAccessoryAction} submitLabel="Remove" pendingLabel="Removing…" inline submitClass="btn btn-secondary !min-h-8 !py-1 !text-xs">
                      <input type="hidden" name="productId" value={id} /><input type="hidden" name="accessoryId" value={a.accessory_id} />
                    </ActionForm>
                  )}
                </li>))}</ul>
            ) : <p className="text-sm text-muted mb-3">No accessories linked.</p>}
            {can(user, "catalogue.manage") && (
              <ActionForm action={setAccessoryAction} submitLabel="Link accessory" resetOnSuccess className="grid gap-2 sm:grid-cols-[2fr_6rem_1.5fr] sm:items-end no-print">
                <input type="hidden" name="productId" value={id} />
                <Field label="Accessory" name="accessoryId"><select id="accessoryId" name="accessoryId" className="input" required><option value="">Choose…</option>
                  {allProducts.filter((x) => x.id !== id).map((x) => <option key={x.id} value={x.id}>{x.name} ({x.code})</option>)}</select></Field>
                <Field label="Qty each" name="accQty"><input id="accQty" name="quantity" type="number" min="0" step="any" defaultValue={1} className="input" required /></Field>
                <Field label="When added to an event" name="mode"><select id="mode" name="mode" className="input" defaultValue="auto">
                  {Object.entries(ACCESSORY_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></Field>
              </ActionForm>
            )}
            <p className="text-xs text-muted mt-2">&ldquo;Always add&rdquo; accessories are added automatically when this item is added to an event on its own. Kits list their own contents.</p>
          </Panel>
        )}

        {(can(user, "stock.intake") || can(user, "stock.adjust") || can(user, "stock.relocate")) && (
          <div className="grid gap-5 lg:grid-cols-2 no-print">
            {can(user, "stock.intake") && (
              <Panel title={p.tracking_type === "serialised" ? "Register a new asset" : "Add new stock"}>
                <ActionForm action={intakeAction} submitLabel={p.tracking_type === "serialised" ? "Register asset" : "Add stock"} resetOnSuccess className="grid gap-3">
                  <input type="hidden" name="productId" value={id} />
                  <input type="hidden" name="kind" value={p.tracking_type === "serialised" ? "asset" : "bulk"} />
                  <input type="hidden" name="idem" value={randomUUID()} />
                  <Field label="Home location" name="homeLocationId">
                    <select id="homeLocationId" name="homeLocationId" required className="input"><option value="">Choose…</option>
                      {locations.filter((l) => l.type !== "site").map((l) => <option key={l.id} value={l.id}>{l.crumb}</option>)}</select>
                  </Field>
                  {p.tracking_type === "serialised" ? (
                    <>
                      <Field label="Asset tag" name="assetCode"><input id="assetCode" name="assetCode" required className="input" /></Field>
                      <Field label="Serial number" name="serialNumber"><input id="serialNumber" name="serialNumber" className="input" /></Field>
                      <Field label="Barcode / QR value" name="barcode"><input id="barcode" name="barcode" className="input" /></Field>
                      {financial && <Field label="Purchase value (£)" name="purchaseValue"><input id="purchaseValue" name="purchaseValue" type="number" step="0.01" min="0" className="input" /></Field>}
                      <Field label="Purchase date" name="purchaseDate"><input id="purchaseDate" name="purchaseDate" type="date" className="input" /></Field>
                    </>
                  ) : (
                    <>
                      <Field label={`Quantity (${p.unit})`} name="quantity"><input id="quantity" name="quantity" type="number" min="0" step={p.allows_decimal ? "any" : "1"} required className="input" /></Field>
                      <Field label="Reason" name="reason"><input id="reason" name="reason" defaultValue="New inventory" className="input" /></Field>
                    </>
                  )}
                </ActionForm>
              </Panel>
            )}
            {p.tracking_type !== "serialised" && can(user, "stock.adjust") && pools.length > 0 && (
              <Panel title="Stock correction (audited)">
                <ActionForm action={correctionAction} submitLabel="Record correction" resetOnSuccess className="grid gap-3">
                  <input type="hidden" name="productId" value={id} />
                  <input type="hidden" name="idem" value={randomUUID()} />
                  <Field label="Stock pool (home location)" name="homeLocationId">
                    <select id="homeLocationId" name="homeLocationId" className="input">{pools.map((x) => <option key={x.poolLocationId} value={x.poolLocationId}>{x.poolLocationName}</option>)}</select>
                  </Field>
                  <Field label="Change in quantity" name="delta" hint="Use a negative number to reduce, e.g. -2. Applies to stock stored in its home location.">
                    <input id="delta" name="delta" type="number" step={p.allows_decimal ? "any" : "1"} required className="input" />
                  </Field>
                  <Field label="Reason (required)" name="reason"><input id="reason" name="reason" required className="input" /></Field>
                </ActionForm>
              </Panel>
            )}
            {can(user, "stock.relocate") && (p.tracking_type === "serialised" ? assets.length > 0 : balances.some((b) => b.state === "stored")) && (
              <Panel title="Move within storage">
                <p className="text-sm text-muted mb-2">Records where it physically is. The home location does not change.</p>
                <ActionForm action={relocateAction} submitLabel="Record move" resetOnSuccess className="grid gap-3">
                  <input type="hidden" name="productId" value={id} />
                  <input type="hidden" name="idem" value={randomUUID()} />
                  {p.tracking_type === "serialised" ? (
                    <Field label="Asset" name="assetId">
                      <select id="assetId" name="assetId" className="input">{assets.filter((a) => a.current_location_id).map((a) => <option key={a.id} value={a.id}>{a.asset_code} (now: {a.current_crumb})</option>)}</select>
                    </Field>
                  ) : (
                    <>
                      <Field label="Stock" name="src">
                        <select id="src" name="src" className="input" required>
                          {balances.filter((b) => b.state === "stored").map((b) => (
                            <option key={b.id} value={`${b.home_location_id}|${b.current_location_id}`}>{fmtQty(b.quantity)} at {b.current_crumb} (home: {b.home_crumb})</option>
                          ))}
                        </select>
                      </Field>
                      <Field label="Quantity" name="quantity"><input id="quantity" name="quantity" type="number" min="0" step={p.allows_decimal ? "any" : "1"} required className="input" /></Field>
                    </>
                  )}
                  <Field label="Move to" name="toLocationId">
                    <select id="toLocationId" name="toLocationId" className="input">{locations.filter((l) => l.type !== "site").map((l) => <option key={l.id} value={l.id}>{l.crumb}</option>)}</select>
                  </Field>
                  <Field label="Reason" name="reason"><input id="reason" name="reason" className="input" /></Field>
                </ActionForm>
              </Panel>
            )}
          </div>
        )}

        <div className="grid gap-5 lg:grid-cols-[2fr_1fr]">
          <Panel title={`Issues & maintenance (${issues.filter((i) => !["resolved", "written_off"].includes(i.status)).length} open)`}>
            <IssueList rows={issues} showProduct={false} empty="No problems reported." />
          </Panel>
          {can(user, "issues.report") && (
            <Panel title="Report a problem" className="no-print">
              <ReportForm productId={id} choices={issueChoices} isBulk={p.tracking_type !== "serialised"} allowsDecimal={p.allows_decimal} unit={p.unit} />
            </Panel>
          )}
        </div>

        <Panel title="Equipment history">
          {history.length ? (
            <div className="overflow-x-auto -m-4"><table className="tbl">
              <thead><tr><th>When</th><th>What</th><th>Asset</th><th className="num">Qty</th><th>From</th><th>To</th><th>Event</th><th>By</th><th>Reason</th></tr></thead>
              <tbody>{history.map((m) => (
                <tr key={m.id}><td className="whitespace-nowrap">{fmtDateTime(m.occurred_at)}</td><td>{MOVEMENT_LABEL[m.movement_type] ?? m.movement_type}</td>
                  <td className="font-mono">{m.asset_code ?? "—"}</td><td className="num">{fmtQty(m.quantity)}</td>
                  <td>{m.from_crumb ?? (m.from_state ? STATE_LABEL[m.from_state]?.label : "—")}</td>
                  <td>{m.to_crumb ?? (m.to_state ? STATE_LABEL[m.to_state]?.label : "Left stock")}</td>
                  <td>{m.event_name ?? "—"}</td><td>{m.display_name}</td><td>{m.reason ?? ""}</td></tr>
              ))}</tbody>
            </table></div>
          ) : <Empty>No movements yet.</Empty>}
        </Panel>

        {can(user, "catalogue.manage") && (
          <details className="bg-panel border border-line rounded-lg no-print">
            <summary className="px-4 py-3 font-semibold cursor-pointer">Edit equipment details</summary>
            <div className="p-4 border-t border-line">
              <ActionForm keepValues action={updateProductAction} submitLabel="Save changes">
                <input type="hidden" name="id" value={id} />
                <input type="hidden" name="version" value={p.version} />
                <ProductFields categories={cats} v={p} showFinancial={financial} />
              </ActionForm>
            </div>
          </details>
        )}
      </div>
    </>
  );
}
