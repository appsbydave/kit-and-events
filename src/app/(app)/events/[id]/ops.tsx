import { randomUUID } from "node:crypto";
import Link from "next/link";
import type { ReactNode } from "react";
import { ActionForm } from "@/components/ActionForm";
import { Badge, Empty, Panel } from "@/components/ui";
import { fmtQty } from "@/lib/format";
import type { CurrentUser } from "@/server/auth/session";
import { can } from "@/server/auth/session";
import { sql } from "@/server/db";
import { listLocations } from "@/server/services/locations";
import { reconciliation } from "@/server/services/operations";
import type { requirementStatus } from "@/server/services/reservations";
import {
  bulkAction, closeEventAction, consumeAction, dispatchAction, foundAction, missingAction, pickAction, putAwayAction, returnAction, unpickAction,
} from "../ops-actions";
import { pickProblemAction } from "../../issues/actions";

const small = "btn btn-secondary !min-h-8 !py-1 !text-xs";
const q = (v: unknown) => Number(v);

export interface OpLine {
  id: string; product_id: string; asset_id: string | null; pool_location_id: string; status: string;
  quantity: number; qty_picked: number; qty_dispatched: number; qty_returned: number; qty_put_away: number;
  qty_consumed: number; qty_missing: number; qty_damaged: number;
  name: string; code: string; unit: string; tracking_type: string; allows_decimal: boolean; handling_instructions: string | null;
  asset_code: string | null; asset_state: string | null; asset_crumb: string | null;
  pool_crumb: string; route_key: string;
  /** Where stored (pickable) stock of this pool currently sits. */
  sources: { location_id: string; crumb: string; quantity: number; route_key: string }[];
}

/** All non-released reservation lines of an event, with where to pick them from. Read-only. */
export async function eventLines(eventId: string): Promise<OpLine[]> {
  const rows = await sql<OpLine[]>`
    SELECT a.id, a.product_id, a.asset_id, a.pool_location_id, a.status, a.quantity, a.qty_picked, a.qty_dispatched, a.qty_returned,
      a.qty_put_away, a.qty_consumed, a.qty_missing, a.qty_damaged,
      p.name, p.code, p.unit, p.tracking_type, p.allows_decimal, p.handling_instructions,
      x.asset_code, x.state AS asset_state, location_breadcrumb(coalesce(x.current_location_id, a.pool_location_id)) AS asset_crumb,
      location_breadcrumb(a.pool_location_id) AS pool_crumb,
      location_route_key(coalesce(x.current_location_id, a.pool_location_id)) AS route_key,
      coalesce((SELECT json_agg(json_build_object('location_id', b.current_location_id, 'crumb', location_breadcrumb(b.current_location_id),
                 'quantity', b.quantity, 'route_key', location_route_key(b.current_location_id)) ORDER BY (b.current_location_id = a.pool_location_id) DESC, location_route_key(b.current_location_id))
                FROM stock_balances b WHERE a.asset_id IS NULL AND b.product_id = a.product_id AND b.home_location_id = a.pool_location_id
                  AND b.state = 'stored' AND b.custody_event_id IS NULL AND b.quantity > 0), '[]') AS sources
    FROM allocations a JOIN products p ON p.id = a.product_id LEFT JOIN assets x ON x.id = a.asset_id
    WHERE a.event_id = ${eventId} AND (a.status <> 'released' OR a.qty_picked > 0)
    ORDER BY route_key, p.name, x.asset_code`;
  return rows.map((r) => ({
    ...r,
    quantity: q(r.quantity), qty_picked: q(r.qty_picked), qty_dispatched: q(r.qty_dispatched), qty_returned: q(r.qty_returned),
    qty_put_away: q(r.qty_put_away), qty_consumed: q(r.qty_consumed), qty_missing: q(r.qty_missing), qty_damaged: q(r.qty_damaged),
    sources: r.sources.map((s) => ({ ...s, quantity: q(s.quantity) })),
  }));
}

const Hidden = ({ eventId, line }: { eventId: string; line: OpLine }) => (
  <><input type="hidden" name="eventId" value={eventId} /><input type="hidden" name="allocationId" value={line.id} /><input type="hidden" name="idem" value={randomUUID()} /></>
);

function QtyInput({ line, max, label }: { line: OpLine; max: number; label: string }) {
  if (line.asset_id) return null;
  return <input name="quantity" type="number" aria-label={label} min="0" max={max} step={line.allows_decimal ? "any" : "1"} defaultValue={max} className="input !w-20 !min-h-8 !py-1" />;
}

function LocationSelect({ name, locations, defaultValue, label, blank }: { name: string; locations: { id: string; crumb: string }[]; defaultValue?: string; label: string; blank?: string }) {
  return (
    <select name={name} aria-label={label} defaultValue={defaultValue ?? ""} className="input !w-auto max-w-56 !min-h-8 !py-1 text-xs">
      {blank !== undefined && <option value="">{blank}</option>}
      {locations.map((l) => <option key={l.id} value={l.id}>{l.crumb}</option>)}
    </select>
  );
}

function Counts({ line }: { line: OpLine }) {
  const f = (n: number) => fmtQty(n, line.unit);
  return <span className="tabular-nums">{f(line.qty_picked)} / {f(line.quantity)} picked · {f(line.qty_dispatched)} sent</span>;
}

// ---------------------------------------------------------------------------
// Pick & Dispatch tab
// ---------------------------------------------------------------------------

export async function PickTab({ e, user, status }: { e: { id: string; status: string }; user: CurrentUser; status: Awaited<ReturnType<typeof requirementStatus>> }) {
  const [lines, locations] = await Promise.all([eventLines(e.id), listLocations(user)]);
  const canPick = can(user, "ops.pick") && !["closed", "cancelled"].includes(e.status);
  const canDispatch = can(user, "ops.dispatch") && !["closed", "cancelled"].includes(e.status);
  const canUnpick = can(user, "ops.pick") && e.status !== "closed";
  const canReport = can(user, "issues.report") && !["closed", "cancelled"].includes(e.status);
  const staging = locations.filter((l) => ["prep_area", "container", "vehicle", "area"].includes(l.type));
  const toPick = lines.filter((l) => l.status !== "released" && l.qty_picked < l.quantity);
  const toSend = lines.filter((l) => l.qty_picked > l.qty_dispatched);
  const shortages = status.filter((s) => s.shortage > 0);

  // Group by where to pick from (route order); assets by their current place.
  const groups = new Map<string, { crumb: string; key: string; rows: ReactNode[] }>();
  const add = (key: string, crumb: string, node: ReactNode) => {
    const g = groups.get(crumb) ?? { crumb, key, rows: [] };
    g.rows.push(node);
    groups.set(crumb, g);
  };

  for (const l of lines) {
    const remaining = l.quantity - l.qty_picked;
    const pickedNotSent = l.qty_picked - l.qty_dispatched;
    const actions = (
      <div className="flex flex-col gap-1.5 items-start no-print">
        {canPick && remaining > 0 && (
          <ActionForm action={pickAction} submitLabel={l.asset_id ? "Pick" : "Pick"} pendingLabel="…" inline submitClass={small}>
            <Hidden eventId={e.id} line={l} />
            <QtyInput line={l} max={remaining} label={`Quantity of ${l.name} to pick`} />
            {!l.asset_id && l.sources.length > 1 && (
              <select name="fromLocationId" aria-label="Pick from" className="input !w-auto max-w-48 !min-h-8 !py-1 text-xs">
                {l.sources.map((s) => <option key={s.location_id} value={s.location_id}>{s.crumb} ({fmtQty(s.quantity)})</option>)}
              </select>
            )}
            {!l.asset_id && l.sources.length === 1 && <input type="hidden" name="fromLocationId" value={l.sources[0].location_id} />}
            <LocationSelect name="toLocationId" locations={staging} label="Stage it at" blank="leave where it is" />
          </ActionForm>
        )}
        {canDispatch && pickedNotSent > 0 && (
          <ActionForm action={dispatchAction} submitLabel="Dispatch" pendingLabel="…" inline submitClass={small}>
            <Hidden eventId={e.id} line={l} /><QtyInput line={l} max={pickedNotSent} label={`Quantity of ${l.name} to dispatch`} />
          </ActionForm>
        )}
        {canUnpick && pickedNotSent > 0 && (
          <ActionForm action={unpickAction} submitLabel="Put back" pendingLabel="…" inline submitClass={small}>
            <Hidden eventId={e.id} line={l} /><QtyInput line={l} max={pickedNotSent} label={`Quantity of ${l.name} to put back`} />
          </ActionForm>
        )}
        {canReport && remaining > 0 && l.status !== "released" && (
          <details className="text-xs">
            <summary className="cursor-pointer underline">Problem?</summary>
            <ActionForm action={pickProblemAction} submitLabel="Report and take out of service" pendingLabel="…" className="grid gap-1.5 mt-1.5" submitClass={small}>
              <Hidden eventId={e.id} line={l} />
              <select name="kind" aria-label="What's wrong" className="input !w-auto !min-h-8 !py-1 text-xs">
                <option value="missing">Can&apos;t find it</option><option value="damaged">Damaged</option><option value="faulty">Faulty</option>
                <option value="incomplete">Incomplete</option><option value="unsafe">Unsafe</option>
              </select>
              <QtyInput line={l} max={remaining} label={`How many ${l.name} have the problem`} />
              {!l.asset_id && l.sources.length > 1 && (
                <select name="fromLocationId" aria-label="Where" className="input !w-auto max-w-48 !min-h-8 !py-1 text-xs">
                  {l.sources.map((s) => <option key={s.location_id} value={s.location_id}>{s.crumb}</option>)}
                </select>
              )}
              {!l.asset_id && l.sources.length === 1 && <input type="hidden" name="fromLocationId" value={l.sources[0].location_id} />}
              <input name="description" required placeholder="What's wrong" aria-label="Describe the problem" className="input !min-h-8 !py-1 text-xs" />
            </ActionForm>
          </details>
        )}
      </div>
    );
    const row = (crumb: string, qty: number | null) => (
      <tr key={l.id + crumb}>
        <td className="w-6"><span className="checkbox-box" aria-hidden /></td>
        <td>
          <div className="font-medium">{l.name}{l.asset_code && <span className="font-mono text-xs"> · {l.asset_code}</span>}</div>
          <div className="text-xs text-muted">{l.code}{crumb !== l.pool_crumb && ` · home: ${l.pool_crumb}`}</div>
          {l.handling_instructions && <div className="text-xs text-warn">▲ {l.handling_instructions}</div>}
        </td>
        <td className="num">{qty === null ? "—" : fmtQty(qty, l.unit)}</td>
        <td className="text-sm"><Counts line={l} />{l.qty_dispatched >= l.quantity && <> <Badge tone="ok">Sent</Badge></>}
          {l.qty_picked >= l.quantity && l.qty_dispatched < l.quantity && <> <Badge tone="info">Picked</Badge></>}</td>
        <td>{actions}</td>
      </tr>
    );
    if (l.asset_id) add(l.route_key, l.asset_crumb ?? l.pool_crumb, row(l.asset_crumb ?? l.pool_crumb, 1));
    else if (remaining <= 0 || l.sources.length === 0) add(l.route_key, l.pool_crumb, row(l.pool_crumb, remaining > 0 ? remaining : null));
    else {
      // Split the remaining quantity across the places it is stored, home first.
      let left = remaining;
      l.sources.forEach((s, i) => {
        if (left <= 0) return;
        const take = Math.min(left, s.quantity);
        left -= take;
        add(s.route_key, s.crumb, i === 0 ? row(s.crumb, take) : (
          <tr key={l.id + s.crumb}><td className="w-6"><span className="checkbox-box" aria-hidden /></td>
            <td><div className="font-medium">{l.name}</div><div className="text-xs text-warn">Also here (not in home location {l.pool_crumb})</div></td>
            <td className="num">{fmtQty(take, l.unit)}</td><td colSpan={2} className="text-xs text-muted">Pick using the line above and choose this place.</td></tr>
        ));
      });
    }
  }
  const sorted = [...groups.values()].sort((a, b) => a.key.localeCompare(b.key));

  return (
    <div className="grid gap-5">
      <div className="flex flex-wrap gap-2 items-center no-print">
        <Link href={`/events/${e.id}/print/pick-list`} className="btn btn-secondary">Print pick list</Link>
        <Link href={`/events/${e.id}/print/kit-list`} className="btn btn-secondary">Print kit list</Link>
        {canPick && toPick.length > 0 && (
          <ActionForm action={bulkAction} submitLabel={`Pick everything left (${toPick.length} lines)`} pendingLabel="Picking…" inline submitClass="btn btn-primary">
            <input type="hidden" name="eventId" value={e.id} /><input type="hidden" name="kind" value="pick" /><input type="hidden" name="idem" value={randomUUID()} />
            {toPick.map((l) => <input key={l.id} type="hidden" name="allocationId" value={l.id} />)}
            <LocationSelect name="toLocationId" locations={staging} label="Stage everything at" blank="leave where it is" />
          </ActionForm>
        )}
        {canDispatch && toSend.length > 0 && (
          <ActionForm action={bulkAction} submitLabel={`Dispatch everything picked (${toSend.length} lines)`} pendingLabel="Dispatching…" inline submitClass="btn btn-primary">
            <input type="hidden" name="eventId" value={e.id} /><input type="hidden" name="kind" value="dispatch" /><input type="hidden" name="idem" value={randomUUID()} />
            {toSend.map((l) => <input key={l.id} type="hidden" name="allocationId" value={l.id} />)}
          </ActionForm>
        )}
      </div>
      {shortages.length > 0 && (
        <Panel title="Not reserved (shortages)">
          <p className="text-sm text-muted mb-2">These have no reserved stock, so they are not on the pick list. Reserve them on the Kit List tab.</p>
          <ul className="text-sm">{shortages.map((s) => <li key={s.productId}><Badge tone="bad">Short {fmtQty(s.shortage)}</Badge> {s.productName}</li>)}</ul>
        </Panel>
      )}
      {sorted.length ? sorted.map((g) => (
        <Panel key={g.crumb} title={g.crumb}>
          <div className="overflow-x-auto -m-4"><table className="tbl">
            <thead><tr><th></th><th>Item</th><th className="num">To pick</th><th>Progress</th><th className="no-print">Do</th></tr></thead>
            <tbody>{g.rows}</tbody>
          </table></div>
        </Panel>
      )) : <Panel><Empty>Nothing is reserved yet. Reserve equipment on the Kit List tab first.</Empty></Panel>}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Returns & Put-away tab
// ---------------------------------------------------------------------------

export async function ReturnsTab({ e, user }: { e: { id: string; status: string; close_exception?: string | null }; user: CurrentUser }) {
  const [lines, locations, rec] = await Promise.all([eventLines(e.id), listLocations(user), reconciliation(sql, user, e.id)]);
  const canReturn = can(user, "ops.return") && e.status !== "closed";
  const canPut = can(user, "ops.putaway") && e.status !== "closed";
  const out = (l: OpLine) => l.qty_dispatched - l.qty_returned - l.qty_consumed - l.qty_missing;
  const waiting = (l: OpLine) => l.qty_returned - l.qty_put_away - l.qty_damaged;
  const outstanding = lines.filter((l) => out(l) > 0);
  const toPutAway = lines.filter((l) => waiting(l) > 0);
  const missing = lines.filter((l) => l.qty_missing > 0);
  const t = rec.totals;

  return (
    <div className="grid gap-5">
      <div className="grid gap-3 grid-cols-2 sm:grid-cols-5">
        {[["Still out", t.outstanding, t.outstanding ? "bad" : "ok"], ["Awaiting put-away", t.awaitingPutAway, t.awaitingPutAway ? "warn" : "ok"],
          ["Picked, not sent", t.pickedNotSent, t.pickedNotSent ? "warn" : "ok"], ["Missing", t.missing, t.missing ? "bad" : "ok"], ["Damaged / faulty", t.damaged, t.damaged ? "warn" : "ok"]]
          .map(([k, v, tone]) => (
            <div key={k as string} className="bg-panel border border-line rounded-lg p-3"><div className="text-xs text-muted">{k}</div>
              <div className={`text-lg font-semibold ${tone === "bad" ? "text-bad" : tone === "warn" ? "text-warn" : ""}`}>{fmtQty(v as number)}</div></div>
          ))}
      </div>

      <Panel title={`Still out (${outstanding.length})`} actions={canReturn && outstanding.length > 1 ? (
        <ActionForm action={bulkAction} submitLabel="All back, good, on their shelves" pendingLabel="Recording…" inline submitClass={small}>
          <input type="hidden" name="eventId" value={e.id} /><input type="hidden" name="kind" value="return" /><input type="hidden" name="idem" value={randomUUID()} />
          {outstanding.map((l) => <input key={l.id} type="hidden" name="allocationId" value={l.id} />)}
        </ActionForm>) : null}>
        {outstanding.length ? (
          <ul className="divide-y divide-line -my-2">{outstanding.map((l) => (
            <li key={l.id} className="py-3 grid gap-2 lg:grid-cols-[1fr_2fr]">
              <div>
                <div className="font-medium">{l.name}{l.asset_code && <span className="font-mono text-xs"> · {l.asset_code}</span>}</div>
                <div className="text-xs text-muted">{fmtQty(out(l), l.unit)} out · home {l.pool_crumb}</div>
              </div>
              {canReturn && (
                <div className="grid gap-1.5">
                  <ActionForm action={returnAction} submitLabel="Record return" pendingLabel="…" inline submitClass={small}>
                    <Hidden eventId={e.id} line={l} /><QtyInput line={l} max={out(l)} label={`Quantity of ${l.name} returned`} />
                    <select name="condition" aria-label="Condition" className="input !w-auto !min-h-8 !py-1 text-xs" defaultValue="good">
                      <option value="good">Good</option><option value="damaged">Damaged</option><option value="faulty">Faulty</option><option value="incomplete">Incomplete</option>
                    </select>
                    <LocationSelect name="toLocationId" locations={locations} defaultValue={l.pool_location_id} label="Received at" />
                    <label className="text-xs inline-flex gap-1 items-center"><input type="checkbox" name="putAway" defaultChecked /> back on its home shelf now</label>
                    <input name="note" placeholder="What's wrong? (if not good)" aria-label="Problem note" className="input !w-48 !min-h-8 !py-1 text-xs" />
                  </ActionForm>
                  <div className="flex flex-wrap gap-2">
                    {l.tracking_type === "consumable" && (
                      <ActionForm action={consumeAction} submitLabel="Used up" pendingLabel="…" inline submitClass={small}>
                        <Hidden eventId={e.id} line={l} /><QtyInput line={l} max={out(l)} label={`Quantity of ${l.name} used`} />
                      </ActionForm>
                    )}
                    <ActionForm action={missingAction} submitLabel="Mark missing" pendingLabel="…" inline submitClass={`${small} !text-bad`}>
                      <Hidden eventId={e.id} line={l} /><QtyInput line={l} max={out(l)} label={`Quantity of ${l.name} missing`} />
                      <input name="note" required placeholder="Last seen where / with whom" aria-label="Missing note" className="input !w-48 !min-h-8 !py-1 text-xs" />
                    </ActionForm>
                  </div>
                </div>
              )}
            </li>
          ))}</ul>
        ) : <Empty>Nothing is out.</Empty>}
      </Panel>

      <Panel title={`Awaiting put-away (${toPutAway.length})`}>
        {toPutAway.length ? (
          <ul className="divide-y divide-line -my-2">{toPutAway.map((l) => (
            <li key={l.id} className="py-2 flex flex-wrap gap-3 items-center justify-between">
              <div><div className="font-medium">{l.name}{l.asset_code && <span className="font-mono text-xs"> · {l.asset_code}</span>}</div>
                <div className="text-xs text-muted">{fmtQty(waiting(l), l.unit)} to put away · home {l.pool_crumb}</div></div>
              {canPut && (
                <ActionForm action={putAwayAction} submitLabel="Put away" pendingLabel="…" inline submitClass={small}>
                  <Hidden eventId={e.id} line={l} /><QtyInput line={l} max={waiting(l)} label={`Quantity of ${l.name} to put away`} />
                  <LocationSelect name="toLocationId" locations={locations} defaultValue={l.pool_location_id} label="Put away at" />
                </ActionForm>
              )}
            </li>
          ))}</ul>
        ) : <Empty>Nothing waiting.</Empty>}
        <p className="text-xs text-muted mt-2">Putting something anywhere other than its home records where it really is and flags it as &ldquo;not in home location&rdquo;.</p>
      </Panel>

      {missing.length > 0 && (
        <Panel title="Missing">
          <ul className="divide-y divide-line -my-2">{missing.map((l) => (
            <li key={l.id} className="py-2 flex flex-wrap gap-3 items-center justify-between">
              <div><span className="font-medium">{l.name}</span> <Badge tone="bad">{fmtQty(l.qty_missing)} missing</Badge></div>
              {canReturn && (
                <ActionForm action={foundAction} submitLabel="Found it" pendingLabel="…" inline submitClass={small}>
                  <Hidden eventId={e.id} line={l} /><QtyInput line={l} max={l.qty_missing} label={`Quantity of ${l.name} found`} />
                  <LocationSelect name="toLocationId" locations={locations} defaultValue={l.pool_location_id} label="Found at" />
                </ActionForm>
              )}
            </li>
          ))}</ul>
        </Panel>
      )}

      <Panel title="Close the event">
        {e.status === "closed" ? (
          <p className="text-sm">Closed.{e.close_exception && <> Exception recorded: &ldquo;{e.close_exception}&rdquo;</>}</p>
        ) : can(user, "events.manage") ? (
          <ActionForm action={closeEventAction} submitLabel="Close event" pendingLabel="Closing…" className="grid gap-2 max-w-xl">
            <input type="hidden" name="eventId" value={e.id} />
            {rec.clean ? <p className="text-sm text-ok">● Everything is back and put away.</p> : (
              <>
                <p className="text-sm text-warn">▲ Not everything is resolved. {can(user, "events.close_with_exception") ? "You can still close it with a written exception, which stays on the event." : "Only an authorised user can close it now."}</p>
                {can(user, "events.close_with_exception") && <textarea name="exception" rows={2} className="input" placeholder="Why it's being closed now, and what happens to the unresolved items" aria-label="Exception note" />}
              </>
            )}
          </ActionForm>
        ) : <p className="text-sm text-muted">Only event managers can close events.</p>}
      </Panel>
    </div>
  );
}
