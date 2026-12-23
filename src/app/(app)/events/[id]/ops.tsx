import { randomUUID } from "node:crypto";
import Link from "next/link";
import { Fragment, type ReactNode } from "react";
import { ActionForm } from "@/components/ActionForm";
import { Icon } from "@/components/Icon";
import { TickRow } from "@/components/TickRow";
import { Badge, Empty, Panel, PlaceName } from "@/components/ui";
import { fmtQty } from "@/lib/format";
import type { CurrentUser } from "@/server/auth/session";
import { can } from "@/server/auth/session";
import { sql } from "@/server/db";
import type { Extra, ExtraStep } from "@/server/services/extras";
import { listLocations } from "@/server/services/locations";
import { reconciliation } from "@/server/services/operations";
import type { requirementStatus } from "@/server/services/reservations";
import {
  bulkAction, closeEventAction, consumeAction, dispatchAction, extraStepAction, foundAction, missingAction, pickAction, putAwayAction, returnAction, unpickAction,
} from "../ops-actions";
import { pickProblemAction } from "../../issues/actions";
import { ScanBox } from "./ScanBox";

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

type Place = { id: string; crumb: string };

const idem = () => randomUUID();
const Hidden = ({ eventId, line }: { eventId: string; line: OpLine }) => (
  <><input type="hidden" name="eventId" value={eventId} /><input type="hidden" name="allocationId" value={line.id} /><input type="hidden" name="idem" value={idem()} /></>
);

/** A visible label above its control. The label wraps the control, so no ids are needed when a form repeats. */
const L = ({ label, children }: { label: string; children: ReactNode }) => (
  <label className="grid gap-1 text-sm font-medium">{label}{children}</label>
);

function Qty({ line, max, label = "How many" }: { line: OpLine; max: number; label?: string }) {
  if (line.asset_id) return null;
  return <L label={label}><input name="quantity" type="number" inputMode={line.allows_decimal ? "decimal" : "numeric"} min="0" max={max} step={line.allows_decimal ? "any" : "1"} defaultValue={max} className="input !w-28" /></L>;
}

function PlaceSelect({ name, places, defaultValue, label, blank }: { name: string; places: Place[]; defaultValue?: string; label: string; blank?: string }) {
  return (
    <L label={label}>
      <select name={name} defaultValue={defaultValue ?? ""} className="input">
        {blank !== undefined && <option value="">{blank}</option>}
        {places.map((l) => <option key={l.id} value={l.id}>{l.crumb}</option>)}
      </select>
    </L>
  );
}

/** What a line has been through. One-off items move as a whole, so their counts are all or nothing. */
type Counts = Pick<OpLine, "quantity" | "qty_picked" | "qty_dispatched" | "qty_returned" | "qty_consumed" | "qty_missing">;
const extraCounts = (x: Extra): Counts => {
  const when = (...s: Extra["status"][]) => (s.includes(x.status) ? x.quantity : 0);
  return {
    quantity: x.quantity, qty_picked: x.quantity - when("needed"), qty_dispatched: x.quantity - when("needed", "picked"),
    qty_returned: when("back"), qty_consumed: when("used"), qty_missing: when("missing"),
  };
};
const extraPlace = (x: Extra) => x.place ?? "No location given";

/** The four steps of an event's kit, so people always know where they are. */
const STEPS = ["Pick", "Send out", "Bring back", "Put away"] as const;

function stepOf(lines: Counts[]): number {
  if (lines.some((l) => l.qty_picked < l.quantity) && !lines.some((l) => l.qty_returned > 0)) return 0;
  if (lines.some((l) => l.qty_picked > l.qty_dispatched)) return 1;
  if (lines.some((l) => out(l) > 0)) return 2;
  return 3;
}

function Progress({ done, total, word, step }: { done: number; total: number; word: string; step: number }) {
  return (
    <div className="no-print sticky top-16 z-[5] -mx-4 border-b border-line bg-panel px-4 py-3 md:static md:mx-0 md:rounded-xl md:border">
      <div className="flex justify-between gap-3">
        <strong className="font-medium">{done} of {total} {word}</strong>
        <span className="text-muted">Step {step + 1} of 4: {STEPS[step]}</span>
      </div>
      <div aria-hidden="true" className="mt-2 h-2 overflow-hidden rounded-full bg-brand-pale">
        <div className="h-full rounded-full bg-marker" style={{ width: `${total ? (done / total) * 100 : 0}%` }} />
      </div>
    </div>
  );
}

interface Row { key: string; done: boolean; node: ReactNode }

/** Everything in one cupboard. Finished cupboards fold themselves away. */
function PlaceGroup({ crumb, rows, doneWord, bulk }: { crumb: string; rows: Row[]; doneWord: string; bulk?: ReactNode }) {
  const done = rows.filter((r) => r.done).length;
  const all = done === rows.length;
  return (
    <details open={!all} className="group min-w-0">
      <summary className={`flex min-h-12 cursor-pointer list-none items-center gap-2.5 [&::-webkit-details-marker]:hidden ${all ? "rounded-xl border border-line bg-panel px-4 group-open:rounded-b-none" : ""}`}>
        <Icon name={all ? "tick" : "pin"} className={`h-5 w-5 ${all ? "text-ok" : "text-brand"}`} />
        <h2 className="min-w-0 flex-1 py-1.5 font-medium">
          <PlaceName crumb={crumb} />
        </h2>
        <span className="whitespace-nowrap text-sm text-muted">{all ? `${rows.length > 1 ? "All " : ""}${rows.length} ${doneWord}` : `${done} of ${rows.length}`}</span>
        <Icon name="chevron" className="h-4 w-4 text-muted transition-transform group-open:rotate-90" />
      </summary>
      <div className={`overflow-hidden border border-line bg-panel ${all ? "rounded-b-xl border-t-0" : "rounded-xl"}`}>
        <ul className="divide-y divide-line">{rows.map((r) => <Fragment key={r.key}>{r.node}</Fragment>)}</ul>
        {bulk && <div className="border-t border-line px-3 pb-3">{bulk}</div>}
      </div>
    </details>
  );
}

/** Name and instruction, with anything less common tucked behind a tap on the name. */
function Item({ line, take, badges, more }: { line: { name: string; asset_code?: string | null; handling_instructions?: string | null }; take: ReactNode; badges?: ReactNode; more?: ReactNode }) {
  const text = (
    <span className="block min-w-0 flex-1">
      <span className="block font-medium">{line.name}{line.asset_code && <span className="font-normal text-muted"> {line.asset_code}</span>}</span>
      <span className="block text-sm text-muted">{take}</span>
      {line.handling_instructions && <span className="block text-sm text-warn">▲ {line.handling_instructions}</span>}
      {badges && <span className="mt-1 flex flex-wrap gap-1.5">{badges}</span>}
    </span>
  );
  if (!more) return text;
  return (
    <details className="group/item">
      <summary className="flex min-h-12 cursor-pointer list-none items-center gap-2 [&::-webkit-details-marker]:hidden">
        {text}
        <Icon name="chevron" className="h-4 w-4 text-muted transition-transform group-open/item:rotate-90" />
        <span className="sr-only">More choices</span>
      </summary>
      <div className="grid gap-4 border-t border-line pb-2 pt-3 mt-2">{more}</div>
    </details>
  );
}

const More = ({ title, children }: { title: string; children: ReactNode }) => (
  <details className="group/more">
    <summary className="flex min-h-11 cursor-pointer items-center font-medium underline">{title}</summary>
    <div className="pt-2">{children}</div>
  </details>
);

const lastPart = (crumb: string) => crumb.split(" → ").pop();
const formCls = "grid gap-3";
const secondary = "btn btn-secondary";
const out = (l: Counts) => l.qty_dispatched - l.qty_returned - l.qty_consumed - l.qty_missing;
const waiting = (l: OpLine) => l.qty_returned - l.qty_put_away - l.qty_damaged;

/** Rows collected under the place they belong to, in walking order. */
function collector() {
  const groups = new Map<string, { crumb: string; key: string; rows: Row[]; left: BulkItem[] }>();
  return {
    add(key: string, crumb: string, row: Row, left?: BulkItem) {
      const g = groups.get(crumb) ?? { crumb, key, rows: [], left: [] };
      g.rows.push(row);
      if (left) g.left.push(left);
      groups.set(crumb, g);
    },
    sorted: () => [...groups.values()].sort((a, b) => a.key.localeCompare(b.key)),
  };
}

interface BulkItem { id: string; from?: string; quantity?: number; /** A one-off item, not a reservation. */ extra?: boolean }

const extraFields = (eventId: string, x: Extra, step: ExtraStep) => ({ eventId, extraId: x.id, step });

/** A form that moves a one-off item on a step. */
function ExtraForm({ eventId, x, step, label, danger, children }: { eventId: string; x: Extra; step: ExtraStep; label: string; danger?: boolean; children?: ReactNode }) {
  return (
    <ActionForm action={extraStepAction} submitLabel={label} pendingLabel="Recording…" className={formCls} submitClass={danger ? "btn btn-danger" : secondary}>
      {Object.entries(extraFields(eventId, x, step)).map(([k, v]) => <input key={k} type="hidden" name={k} value={v} />)}
      {children}
    </ActionForm>
  );
}

const OneOff = () => <Badge tone="off">One-off item</Badge>;

function BulkForm({ eventId, kind, items, label, pending, primary = false, children }: { eventId: string; kind: "pick" | "dispatch" | "return"; items: BulkItem[]; label: string; pending: string; primary?: boolean; children?: ReactNode }) {
  return (
    <ActionForm action={bulkAction} submitLabel={label} pendingLabel={pending} className="grid gap-1" submitClass={`btn ${primary ? "btn-primary" : "btn-secondary"} !whitespace-normal`}>
      <input type="hidden" name="eventId" value={eventId} /><input type="hidden" name="kind" value={kind} /><input type="hidden" name="idem" value={idem()} />
      {items.map((i) => i.extra ? <input key={i.id} type="hidden" name="extraId" value={i.id} /> : (
        <Fragment key={i.id + i.from}>
          <input type="hidden" name="allocationId" value={i.id} />
          {kind === "pick" && <><input type="hidden" name="from" value={i.from ?? ""} /><input type="hidden" name="qty" value={i.quantity ?? ""} /></>}
        </Fragment>
      ))}
      {children}
    </ActionForm>
  );
}

// ---------------------------------------------------------------------------
// Pick & Dispatch tab
// ---------------------------------------------------------------------------

export async function PickTab({ e, user, status, extras }: { e: { id: string; status: string; site_id: string | null; venue_site_id: string | null }; user: CurrentUser; status: Awaited<ReturnType<typeof requirementStatus>>; extras: Extra[] }) {
  const [lines, locations] = await Promise.all([eventLines(e.id), listLocations(user)]);
  const live = !["closed", "cancelled"].includes(e.status);
  const canPick = can(user, "ops.pick", [e.site_id, e.venue_site_id]) && live;
  const canDispatch = can(user, "ops.dispatch", [e.site_id, e.venue_site_id]) && live;
  const canUnpick = can(user, "ops.pick", [e.site_id, e.venue_site_id]) && e.status !== "closed";
  const canReport = can(user, "issues.report", [e.site_id, e.venue_site_id]) && live;
  const staging = locations.filter((l) => ["prep_area", "container", "vehicle", "area"].includes(l.type));
  const toSend: BulkItem[] = [
    ...lines.filter((l) => l.qty_picked > l.qty_dispatched),
    ...extras.filter((x) => x.status === "picked").map((x) => ({ id: x.id, extra: true })),
  ];
  const shortages = status.filter((s) => s.shortage > 0);
  const groups = collector();

  for (const l of lines) {
    const left = l.quantity - l.qty_picked;
    const unsent = l.qty_picked - l.qty_dispatched;
    const some = l.qty_picked > 0 && left > 0 ? `, ${fmtQty(l.qty_picked)} already picked` : "";
    const badges = l.qty_dispatched >= l.quantity ? <Badge tone="info">Sent</Badge> : l.qty_dispatched > 0 ? <Badge tone="info">{fmtQty(l.qty_dispatched)} sent</Badge> : null;

    const partSend = canDispatch && unsent > 0 && (
      <ActionForm action={dispatchAction} submitLabel="Send out just this" pendingLabel="Sending…" className={formCls} submitClass={secondary}>
        <Hidden eventId={e.id} line={l} /><Qty line={l} max={unsent} />
      </ActionForm>
    );
    const partUnpick = canUnpick && unsent > 0 && (
      <ActionForm action={unpickAction} submitLabel="Put back" pendingLabel="Putting back…" className={formCls} submitClass={secondary}>
        <Hidden eventId={e.id} line={l} /><Qty line={l} max={unsent} />
      </ActionForm>
    );
    const sendAndBack = <>{partSend && <More title={l.asset_id ? "Send this out now" : "Send some out now"}>{partSend}</More>}
      {left > 0 && partUnpick && <More title="Put some back">{partUnpick}</More>}</>;

    if (left <= 0) {
      const crumb = l.asset_id ? l.asset_crumb ?? l.pool_crumb : l.pool_crumb;
      const undo = canUnpick && l.qty_dispatched === 0;
      groups.add(l.route_key, crumb, { key: l.id, done: true, node: (
        <TickRow done label={`${l.name} ${l.asset_code ?? ""} picked`} action={undo ? unpickAction : undefined} fields={{ eventId: e.id, allocationId: l.id, idem: idem() }}>
          <Item line={l} badges={badges} take={<>{fmtQty(l.quantity, l.unit)} picked{undo && crumb !== l.pool_crumb && `. Unticking puts it back in ${lastPart(l.pool_crumb)}`}</>}
            more={unsent > 0 && (partSend || (!undo && partUnpick)) ? <>{sendAndBack}{!undo && partUnpick && <More title="Put some back">{partUnpick}</More>}</> : undefined} />
        </TickRow>
      ) });
      continue;
    }

    // What's left to pick, split across the places it is stored, home first.
    const places: { key: string; crumb: string; from?: string; take: number }[] = [];
    if (l.asset_id) {
      if (l.asset_state === "stored") places.push({ key: l.route_key, crumb: l.asset_crumb ?? l.pool_crumb, take: 1 });
    } else {
      let need = left;
      for (const s of l.sources) {
        if (need <= 0) break;
        const take = Math.min(need, s.quantity);
        need -= take;
        places.push({ key: s.route_key, crumb: s.crumb, from: s.location_id, take });
      }
    }
    if (!places.length) {
      groups.add(l.route_key, l.asset_crumb ?? l.pool_crumb, { key: l.id, done: false, node: (
        <TickRow done={false} label={`${l.name} picked`}>
          <Item line={l} take={`${fmtQty(left, l.unit)} still needed${some}`} badges={<Badge tone="bad">None in store to pick</Badge>} more={unsent > 0 ? sendAndBack : undefined} />
        </TickRow>
      ) });
      continue;
    }
    places.forEach((p, i) => {
      const from = p.from && <input type="hidden" name="fromLocationId" value={p.from} />;
      const fields: Record<string, string> = { eventId: e.id, allocationId: l.id, idem: idem() };
      if (p.from) { fields.fromLocationId = p.from; fields.quantity = String(p.take); }
      groups.add(p.key, p.crumb, { key: `${l.id}-${p.crumb}`, done: false, node: (
        <TickRow done={false} label={`${l.name} ${l.asset_code ?? ""} picked`} action={canPick ? pickAction : undefined} fields={fields}>
          <Item line={l} badges={i === 0 ? badges : null}
            take={<>Take {fmtQty(p.take, l.unit)}{i === 0 && some}{p.crumb !== l.pool_crumb && `. Usually kept in ${lastPart(l.pool_crumb)}`}</>}
            more={canPick || canReport || unsent > 0 ? <>
              {canPick && <More title={l.asset_id ? "Move it to a packing area" : "Take a different amount"}>
                <ActionForm action={pickAction} submitLabel="Pick" pendingLabel="Picking…" className={formCls} submitClass={secondary}>
                  <Hidden eventId={e.id} line={l} />{from}<Qty line={l} max={p.take} />
                  <PlaceSelect name="toLocationId" places={staging} label="Put it ready at" blank="Leave it where it is" />
                </ActionForm>
              </More>}
              {canReport && <More title="Report a problem">
                <ActionForm action={pickProblemAction} submitLabel="Report and take out of service" pendingLabel="Reporting…" className={formCls} submitClass={`${secondary} !whitespace-normal`}>
                  <Hidden eventId={e.id} line={l} />{from}
                  <L label="What's wrong"><select name="kind" className="input">
                    <option value="missing">Can&apos;t find it</option><option value="damaged">Damaged</option><option value="faulty">Faulty</option>
                    <option value="incomplete">Incomplete</option><option value="unsafe">Unsafe</option>
                  </select></L>
                  <Qty line={l} max={p.take} label="How many have the problem" />
                  <L label="Describe it"><input name="description" required className="input" /></L>
                </ActionForm>
              </More>}
              {i === 0 && sendAndBack}
            </> : undefined} />
        </TickRow>
      ) }, { id: l.id, from: p.from, quantity: p.from ? p.take : undefined });
    });
  }

  for (const x of extras) {
    const needed = x.status === "needed";
    const undo = canUnpick && x.status === "picked";
    groups.add(x.route_key, extraPlace(x), { key: x.id, done: !needed, node: (
      <TickRow done={!needed} label={`${x.name} picked`} action={(needed && canPick) || undo ? extraStepAction : undefined} fields={extraFields(e.id, x, needed ? "pick" : "unpick")}>
        <Item line={x} badges={<><OneOff />{!needed && x.status !== "picked" && <Badge tone="info">Sent</Badge>}</>} take={needed ? `Take ${fmtQty(x.quantity)}` : `${fmtQty(x.quantity)} picked`}
          more={x.status === "picked" && canDispatch ? <More title="Send this out now"><ExtraForm eventId={e.id} x={x} step="send" label="Send out just this" /></More> : undefined} />
      </TickRow>
    ) }, needed ? { id: x.id, extra: true } : undefined);
  }

  const all: Counts[] = [...lines, ...extras.map(extraCounts)];
  const sorted = groups.sorted();
  const left = sorted.flatMap((g) => g.left);
  const picked = all.filter((l) => l.qty_picked >= l.quantity).length;
  const lineCount = (n: number) => `${n} line${n === 1 ? "" : "s"}`;
  const send = canDispatch && toSend.length > 0 && (
    <BulkForm eventId={e.id} kind="dispatch" items={toSend} label={`Send out everything picked (${lineCount(toSend.length)})`} pending="Sending out…" primary={!left.length} />
  );

  return (
    <div className="grid gap-4">
      {all.length > 0 && <Progress done={picked} total={all.length} word="picked" step={stepOf(all)} />}
      {canPick && left.some((i) => !i.extra) && <ScanBox eventId={e.id} mode="pick" />}
      {shortages.length > 0 && (
        <Panel title="Not reserved (shortages)">
          <p className="text-sm text-muted mb-2">These have no reserved stock, so they are not on the pick list. Reserve them on the Kit List tab.</p>
          <ul className="text-sm">{shortages.map((s) => <li key={s.productId}><Badge tone="bad">Short {fmtQty(s.shortage)}</Badge> {s.productName}</li>)}</ul>
        </Panel>
      )}
      {!left.length && send && <Panel title="All picked"><p className="mb-1">When the kit leaves, record it here.</p>{send}</Panel>}
      {sorted.length ? (
        <div className="grid items-start gap-4 lg:grid-cols-2">
          {sorted.map((g) => (
            <PlaceGroup key={g.crumb} crumb={g.crumb} rows={g.rows} doneWord="picked"
              bulk={canPick && g.left.length > 1 ? <BulkForm eventId={e.id} kind="pick" items={g.left} label="Pick all in this place" pending="Picking…" /> : undefined} />
          ))}
        </div>
      ) : <Panel><Empty>Nothing is reserved yet. Reserve equipment on the Kit List tab first.</Empty></Panel>}
      {left.length > 0 && (canPick || send) && (
        <Panel title="All at once">
          <div className="grid gap-5 sm:grid-cols-2">
            {canPick && (
              <BulkForm eventId={e.id} kind="pick" items={left} label={`Pick everything left (${lineCount(new Set(left.map((i) => i.id)).size)})`} pending="Picking…">
                <PlaceSelect name="toLocationId" places={staging} label="Put it all ready at" blank="Leave it where it is" />
              </BulkForm>
            )}
            {send && <div className="self-end">{send}</div>}
          </div>
        </Panel>
      )}
      <div className="flex flex-wrap gap-2 no-print">
        <Link href={`/events/${e.id}/print/pick-list`} className="btn btn-secondary">Print pick list</Link>
        <Link href={`/events/${e.id}/print/kit-list`} className="btn btn-secondary">Print kit list</Link>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Returns & Put-away tab
// ---------------------------------------------------------------------------

export async function ReturnsTab({ e, user, extras }: { e: { id: string; status: string; site_id: string | null; venue_site_id: string | null; close_exception?: string | null }; user: CurrentUser; extras: Extra[] }) {
  const [lines, locations, rec] = await Promise.all([eventLines(e.id), listLocations(user), reconciliation(sql, user, e.id)]);
  const canReturn = can(user, "ops.return", [e.site_id, e.venue_site_id]) && e.status !== "closed";
  const canPut = can(user, "ops.putaway", [e.site_id, e.venue_site_id]) && e.status !== "closed";
  const sent = lines.filter((l) => l.qty_dispatched > 0);
  const outstanding = sent.filter((l) => out(l) > 0);
  const toPutAway = lines.filter((l) => waiting(l) > 0);
  const missing = lines.filter((l) => l.qty_missing > 0);
  const sentExtras = extras.filter((x) => x.status !== "needed" && x.status !== "picked");
  const outExtras = sentExtras.filter((x) => x.status === "sent");
  const lostExtras = sentExtras.filter((x) => x.status === "missing");
  const toReturn: BulkItem[] = [...outstanding, ...outExtras.map((x) => ({ id: x.id, extra: true }))];
  const sentCount = sent.length + sentExtras.length;
  const t = rec.totals;
  const groups = collector();

  for (const l of sent) {
    const n = out(l);
    const done = n <= 0;
    const badges = <>
      {l.qty_missing > 0 && <Badge tone="bad">{fmtQty(l.qty_missing)} missing</Badge>}
      {l.qty_damaged > 0 && <Badge tone="warn">{fmtQty(l.qty_damaged)} damaged or faulty</Badge>}
      {l.qty_consumed > 0 && <Badge tone="off">{fmtQty(l.qty_consumed)} used up</Badge>}
      {waiting(l) > 0 && <Badge tone="warn">{fmtQty(waiting(l))} to put away</Badge>}
    </>;
    groups.add(l.route_key, l.pool_crumb, { key: l.id, done, node: (
      <TickRow done={done && l.qty_missing === 0} label={done ? `${l.name} ${l.asset_code ?? ""} dealt with` : `${l.name} ${l.asset_code ?? ""} back on its shelf`}
        action={!done && canReturn ? returnAction : undefined} fields={{ eventId: e.id, allocationId: l.id, idem: idem(), condition: "good", putAway: "on" }}>
        <Item line={l} badges={badges} take={done ? `${l.qty_returned > 0 ? fmtQty(l.qty_returned, l.unit) : "None"} came back` : <>{fmtQty(n, l.unit)} to come back{l.qty_returned > 0 && `, ${fmtQty(l.qty_returned)} already here`}</>}
          more={!done && canReturn ? <>
            <More title={l.asset_id ? "Damaged, or not going on its shelf yet" : "Some of them, damaged, or not going on the shelf yet"}>
              <ActionForm action={returnAction} submitLabel="Record return" pendingLabel="Recording…" className={formCls} submitClass={secondary}>
                <Hidden eventId={e.id} line={l} /><Qty line={l} max={n} label="How many came back" />
                <L label="Condition"><select name="condition" className="input" defaultValue="good">
                  <option value="good">Good</option><option value="damaged">Damaged</option><option value="faulty">Faulty</option><option value="incomplete">Incomplete</option>
                </select></L>
                <L label="What's wrong (if not good)"><input name="note" className="input" /></L>
                <PlaceSelect name="toLocationId" places={locations} defaultValue={l.pool_location_id} label="Where it is now" />
                <label className="flex min-h-11 items-center gap-2.5 text-sm"><input type="checkbox" name="putAway" defaultChecked className="h-5 w-5" /> It&apos;s back on its own shelf</label>
              </ActionForm>
            </More>
            {l.tracking_type === "consumable" && <More title="Used up">
              <ActionForm action={consumeAction} submitLabel="Record as used" pendingLabel="Recording…" className={formCls} submitClass={secondary}>
                <Hidden eventId={e.id} line={l} /><Qty line={l} max={n} label="How many were used" />
              </ActionForm>
            </More>}
            <More title="It's missing">
              <ActionForm action={missingAction} submitLabel="Mark missing" pendingLabel="Recording…" className={formCls} submitClass="btn btn-danger">
                <Hidden eventId={e.id} line={l} /><Qty line={l} max={n} label="How many are missing" />
                <L label="Last seen where, or with whom"><input name="note" required className="input" /></L>
              </ActionForm>
            </More>
          </> : undefined} />
      </TickRow>
    ) }, done ? undefined : { id: l.id });
  }

  for (const x of sentExtras) {
    const isOut = x.status === "sent";
    groups.add(x.route_key, extraPlace(x), { key: x.id, done: !isOut, node: (
      <TickRow done={!isOut && x.status !== "missing"} label={isOut ? `${x.name} back in its place` : `${x.name} dealt with`}
        action={isOut && canReturn ? extraStepAction : undefined} fields={extraFields(e.id, x, "back")}>
        <Item line={x} badges={<><OneOff />{x.status === "missing" && <Badge tone="bad">Missing</Badge>}</>}
          take={isOut ? `${fmtQty(x.quantity)} to come back` : x.status === "back" ? `${fmtQty(x.quantity)} came back` : x.status === "used" ? "Used up or left there" : "Didn't come back"}
          more={isOut && canReturn ? <>
            <More title="It isn't coming back"><p className="mb-1 text-sm text-muted">For things that were used up, given away or left at the venue, like flowers.</p>
              <ExtraForm eventId={e.id} x={x} step="used" label="Used up or left there" /></More>
            <More title="It's missing"><ExtraForm eventId={e.id} x={x} step="missing" label="Mark missing" danger>
              <L label="Last seen where, or with whom"><input name="note" required className="input" /></L></ExtraForm></More>
          </> : undefined} />
      </TickRow>
    ) }, isOut ? { id: x.id, extra: true } : undefined);
  }

  const away = collector();
  for (const l of toPutAway) away.add(l.route_key, l.pool_crumb, { key: l.id, done: false, node: (
    <TickRow done={false} label={`${l.name} ${l.asset_code ?? ""} put away`} action={canPut ? putAwayAction : undefined}
      fields={{ eventId: e.id, allocationId: l.id, idem: idem(), toLocationId: l.pool_location_id }}>
      <Item line={l} take={`${fmtQty(waiting(l), l.unit)} to put away`} more={canPut ? (
        <More title="Put it somewhere else">
          <ActionForm action={putAwayAction} submitLabel="Put away" pendingLabel="Recording…" className={formCls} submitClass={secondary}>
            <Hidden eventId={e.id} line={l} /><Qty line={l} max={waiting(l)} />
            <PlaceSelect name="toLocationId" places={locations} defaultValue={l.pool_location_id} label="Where it's going" />
            <p className="text-sm text-muted">Anywhere other than its home is recorded, and flagged as &ldquo;not in home location&rdquo;.</p>
          </ActionForm>
        </More>
      ) : undefined} />
    </TickRow>
  ) });

  const sorted = groups.sorted();
  return (
    <div className="grid gap-4">
      {sentCount > 0 && <Progress done={sentCount - toReturn.length} total={sentCount} word="dealt with" step={stepOf([...lines, ...extras.map(extraCounts)])} />}
      {canReturn && outstanding.length > 0 && <ScanBox eventId={e.id} mode="return" />}
      {t.pickedNotSent > 0 && (
        <p className="rounded-xl bg-warn-bg p-3 text-sm text-warn">▲ {fmtQty(t.pickedNotSent)} picked but not sent out. <Link href={`/events/${e.id}?tab=pick`} className="underline">Send out or put back</Link></p>
      )}
      {sorted.length ? (
        <>
          {canReturn && toReturn.length > 0 && <p className="text-sm text-muted">Tick each item once it&apos;s back on its shelf in good order. A return can&apos;t be unticked. Tap its name if it&apos;s damaged, missing or going somewhere else.</p>}
          <div className="grid items-start gap-4 lg:grid-cols-2">
            {sorted.map((g) => (
              <PlaceGroup key={g.crumb} crumb={g.crumb} rows={g.rows} doneWord="dealt with"
                bulk={canReturn && g.left.length > 1 ? <BulkForm eventId={e.id} kind="return" items={g.left} label="Everything here is back and in good order" pending="Recording…" /> : undefined} />
            ))}
          </div>
        </>
      ) : <Panel><Empty>Nothing has been sent out yet, so there is nothing to bring back.</Empty></Panel>}

      {toPutAway.length > 0 && (
        <section className="grid gap-2">
          <h2 className="text-lg font-medium">Waiting to be put away</h2>
          <div className="grid items-start gap-4 lg:grid-cols-2">
            {away.sorted().map((g) => <PlaceGroup key={g.crumb} crumb={g.crumb} rows={g.rows} doneWord="put away" />)}
          </div>
        </section>
      )}

      {missing.length + lostExtras.length > 0 && (
        <Panel title="Missing">
          <ul className="divide-y divide-line -my-2">{missing.map((l) => (
            <li key={l.id} className="py-3">
              <Item line={l} take={`${fmtQty(l.qty_missing, l.unit)} missing`} more={canReturn ? (
                <More title="Found it">
                  <ActionForm action={foundAction} submitLabel="Record as found" pendingLabel="Recording…" className={formCls} submitClass={secondary}>
                    <Hidden eventId={e.id} line={l} /><Qty line={l} max={l.qty_missing} label="How many turned up" />
                    <PlaceSelect name="toLocationId" places={locations} defaultValue={l.pool_location_id} label="Where it is now" />
                  </ActionForm>
                </More>
              ) : undefined} />
            </li>
          ))}{lostExtras.map((x) => (
            <li key={x.id} className="py-3">
              <Item line={x} badges={<OneOff />} take={`${fmtQty(x.quantity)} missing`} more={canReturn ? (
                <More title="Found it"><ExtraForm eventId={e.id} x={x} step="back" label="Found and back in its place" /></More>
              ) : undefined} />
            </li>
          ))}</ul>
        </Panel>
      )}

      {canReturn && toReturn.length > 1 && sorted.length > 1 && (
        <Panel title="All at once">
          <BulkForm eventId={e.id} kind="return" items={toReturn} label="All back, good, on their shelves" pending="Recording…" />
        </Panel>
      )}

      <Panel title="Close the event">
        {e.status === "closed" ? (
          <p className="text-sm">Closed.{e.close_exception && <> Exception recorded: &ldquo;{e.close_exception}&rdquo;</>}</p>
        ) : can(user, "events.manage", [e.site_id, e.venue_site_id]) ? (
          <ActionForm action={closeEventAction} submitLabel="Close event" pendingLabel="Closing…" className="grid gap-2 max-w-xl">
            <input type="hidden" name="eventId" value={e.id} />
            {rec.clean ? <p className="text-sm text-ok">● Everything is back and put away.</p> : (
              <>
                <p className="text-sm text-warn">▲ Not everything is resolved. {can(user, "events.close_with_exception", [e.site_id, e.venue_site_id]) ? "You can still close it with a written exception, which stays on the event." : "Only an authorised user can close it now."}</p>
                {can(user, "events.close_with_exception", [e.site_id, e.venue_site_id]) && <textarea name="exception" rows={2} className="input" placeholder="Why it's being closed now, and what happens to the unresolved items" aria-label="Exception note" />}
              </>
            )}
          </ActionForm>
        ) : <p className="text-sm text-muted">Only event managers can close events.</p>}
      </Panel>
    </div>
  );
}
