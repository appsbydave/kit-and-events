/**
 * Phase 3: the physical lifecycle of reserved equipment.
 *
 *   reserved → pick → dispatch → return (inspected on receipt) → put away
 *                                   ↘ consumed / missing (→ found later)
 *
 * Every step is a ledger movement plus an allocation counter change, in one
 * transaction, guarded by an idempotency key so a double-tap can't apply twice.
 * Bulk stock that belongs to an event (picked, dispatched, awaiting put-away,
 * missing) carries custody_event_id so each event's stock is kept apart.
 * Printing and viewing never change stock.
 */
import { sql as rootSql } from "@/server/db";
import { DomainError } from "@/server/errors";
import { round3 } from "./availability-core";
import {
  alreadyApplied, inTransaction, lockAsset, moveAsset, moveBulk, type Actor, type StockState, type Tx,
} from "./inventory";
import { createIssueTx, resolveFoundForAllocationTx } from "./issues";
import { audit } from "./reservations";

type Condition = "good" | "damaged" | "faulty" | "incomplete";

interface AllocationRow {
  id: string;
  event_id: string;
  product_id: string;
  asset_id: string | null;
  pool_location_id: string;
  quantity: number;
  status: string;
  qty_picked: number;
  qty_dispatched: number;
  qty_returned: number;
  qty_put_away: number;
  qty_consumed: number;
  qty_missing: number;
  qty_damaged: number;
  event_status: string;
  event_name: string;
  product_name: string;
  tracking_type: "serialised" | "bulk" | "consumable";
  allows_decimal: boolean;
}

const n = (v: unknown) => Number(v);

async function lockAllocation(tx: Tx, actor: Actor, allocationId: string): Promise<AllocationRow> {
  const [a] = await tx<AllocationRow[]>`
    SELECT a.*, e.status AS event_status, e.name AS event_name, p.name AS product_name, p.tracking_type, p.allows_decimal
    FROM allocations a JOIN events e ON e.id = a.event_id JOIN products p ON p.id = a.product_id
    WHERE a.id = ${allocationId} AND a.organisation_id = ${actor.organisationId}
    FOR UPDATE OF a`;
  if (!a) throw new DomainError("Reservation line not found.", "not_found");
  for (const k of ["quantity", "qty_picked", "qty_dispatched", "qty_returned", "qty_put_away", "qty_consumed", "qty_missing", "qty_damaged"] as const)
    (a as unknown as Record<string, number>)[k] = n(a[k]);
  if (a.event_status === "closed") throw new DomainError("This event is closed.", "conflict");
  return a;
}

function checkQty(a: AllocationRow, qty: number, max: number, what: string) {
  if (!Number.isFinite(qty) || !(qty > 0)) throw new DomainError("Quantity must be greater than zero.");
  if (!a.allows_decimal && !Number.isInteger(qty)) throw new DomainError(`${a.product_name} is counted in whole units.`);
  if (qty > max + 1e-9)
    throw new DomainError(`Only ${round3(max)} of ${a.product_name} can be ${what} on this line.`, "conflict");
  return round3(qty);
}

async function assertLocation(tx: Tx, actor: Actor, locationId: string) {
  const [l] = await tx`SELECT is_archived FROM locations WHERE id = ${locationId} AND organisation_id = ${actor.organisationId}`;
  if (!l) throw new DomainError("Location not found.", "not_found");
  if (l.is_archived) throw new DomainError("That location is archived.");
}

/** Take `qty` of a pool that this event holds in `state`, from whichever locations it sits in. */
async function moveEventBulk(
  tx: Tx, actor: Actor, a: AllocationRow, qty: number, fromState: StockState,
  to: { state: StockState; locationId?: string | null; eventId?: string | null } | null,
  m: { type: "unpick" | "dispatch" | "return" | "consume" | "mark_missing" | "found" | "put_away"; reason?: string | null; condition?: Condition | null; idempotencyKey?: string | null },
) {
  const rows = await tx<{ current_location_id: string | null; quantity: number }[]>`
    SELECT current_location_id, quantity FROM stock_balances
    WHERE product_id = ${a.product_id} AND home_location_id = ${a.pool_location_id}
      AND custody_event_id = ${a.event_id} AND state = ${fromState} AND quantity > 0
    ORDER BY location_route_key(current_location_id) NULLS FIRST FOR UPDATE`;
  let left = qty;
  let part = 0;
  for (const r of rows) {
    if (left <= 0) break;
    const take = round3(Math.min(left, n(r.quantity)));
    await moveBulk(tx, actor, {
      type: m.type, productId: a.product_id, homeLocationId: a.pool_location_id, quantity: take,
      from: { state: fromState, locationId: r.current_location_id, eventId: a.event_id },
      to: to ? { state: to.state, locationId: to.locationId === undefined ? r.current_location_id : to.locationId, eventId: to.eventId ?? null } : null,
      eventId: a.event_id, allocationId: a.id, reason: m.reason ?? null, condition: m.condition ?? null,
      idempotencyKey: m.idempotencyKey ? `${m.idempotencyKey}#${part++}` : null,
    });
    left = round3(left - take);
  }
  if (left > 0) throw new DomainError(`The stock records don't hold enough ${a.product_name} for this event in that state.`, "conflict");
}

export async function eventProgress(tx: Tx, eventId: string) {
  // Status is a planning label only; nudge it forward from movements, never backwards.
  const [t] = await tx<{ q: number; picked: number; dispatched: number; back: number; status: string }[]>`
    SELECT coalesce(sum(a.q),0) AS q, coalesce(sum(a.picked),0) AS picked, coalesce(sum(a.dispatched),0) AS dispatched,
           coalesce(sum(a.back),0) AS back, e.status
    FROM events e LEFT JOIN (
      SELECT event_id, quantity AS q, qty_picked AS picked, qty_dispatched AS dispatched, qty_returned + qty_consumed + qty_missing AS back
        FROM allocations WHERE event_id = ${eventId} AND status <> 'released'
      UNION ALL
      SELECT event_id, quantity, qty_picked, qty_dispatched, qty_returned + qty_consumed + qty_missing
        FROM event_extra_progress WHERE event_id = ${eventId}) a ON a.event_id = e.id
    WHERE e.id = ${eventId} GROUP BY e.status`;
  if (!t || ["cancelled", "closed", "draft"].includes(t.status)) return;
  const order = ["requirements_ready", "confirmed", "preparing", "ready_for_dispatch", "dispatched", "returning", "reconciliation"];
  let next = t.status;
  if (n(t.dispatched) > 0 && n(t.back) >= n(t.dispatched)) next = "reconciliation";
  else if (n(t.back) > 0) next = "returning";
  else if (n(t.dispatched) > 0) next = "dispatched";
  else if (n(t.picked) > 0 && n(t.picked) >= n(t.q)) next = "ready_for_dispatch";
  else if (n(t.picked) > 0) next = "preparing";
  if (order.indexOf(next) > order.indexOf(t.status))
    await tx`UPDATE events SET status = ${next}::event_status, version = version + 1 WHERE id = ${eventId}`;
}

type Common = { allocationId: string; idempotencyKey?: string | null };

// ---------------------------------------------------------------------------
// Pick / un-pick
// ---------------------------------------------------------------------------

/**
 * Pick reserved stock. Bulk: from `fromLocationId` (defaults to the pool's home)
 * to `toLocationId` (a staging/prep area or case; defaults to where it was).
 */
export async function pick(actor: Actor, input: Common & { quantity?: number; fromLocationId?: string | null; toLocationId?: string | null }, sql = rootSql) {
  return inTransaction(async (tx) => {
    if (await alreadyApplied(tx, actor, input.idempotencyKey ? input.idempotencyKey + "#0" : null)) return { duplicate: true };
    const a = await lockAllocation(tx, actor, input.allocationId);
    if (a.status === "released") throw new DomainError("This reservation was released.", "conflict");
    if (a.event_status === "cancelled") throw new DomainError("This event is cancelled; nothing more can be picked.", "conflict");
    if (input.toLocationId) await assertLocation(tx, actor, input.toLocationId);
    const qty = checkQty(a, input.quantity ?? (a.asset_id ? 1 : a.quantity - a.qty_picked), a.quantity - a.qty_picked, "picked");
    if (a.asset_id) {
      const asset = await lockAsset(tx, actor, a.asset_id);
      await moveAsset(tx, actor, asset, {
        type: "pick", expectState: ["stored"], to: { state: "picked", locationId: input.toLocationId ?? asset.current_location_id, eventId: a.event_id },
        eventId: a.event_id, allocationId: a.id, idempotencyKey: input.idempotencyKey ? input.idempotencyKey + "#0" : null,
      });
    } else {
      const from = input.fromLocationId ?? a.pool_location_id;
      await assertLocation(tx, actor, from);
      await moveBulk(tx, actor, {
        type: "pick", productId: a.product_id, homeLocationId: a.pool_location_id, quantity: qty,
        from: { state: "stored", locationId: from }, to: { state: "picked", locationId: input.toLocationId ?? from, eventId: a.event_id },
        eventId: a.event_id, allocationId: a.id, idempotencyKey: input.idempotencyKey ? input.idempotencyKey + "#0" : null,
      });
    }
    await tx`UPDATE allocations SET qty_picked = qty_picked + ${qty}, version = version + 1, updated_at = now() WHERE id = ${a.id}`;
    await eventProgress(tx, a.event_id);
    return { duplicate: false, quantity: qty };
  }, sql);
}

/** Put picked (not yet dispatched) stock back. Goes back to its home location unless told otherwise. */
export async function unpick(actor: Actor, input: Common & { quantity?: number; toLocationId?: string | null }, sql = rootSql) {
  return inTransaction(async (tx) => {
    if (await alreadyApplied(tx, actor, input.idempotencyKey ? input.idempotencyKey + "#0" : null)) return { duplicate: true };
    const a = await lockAllocation(tx, actor, input.allocationId);
    const qty = checkQty(a, input.quantity ?? a.qty_picked - a.qty_dispatched, a.qty_picked - a.qty_dispatched, "un-picked");
    const to = input.toLocationId ?? a.pool_location_id;
    await assertLocation(tx, actor, to);
    if (a.asset_id) {
      const asset = await lockAsset(tx, actor, a.asset_id);
      await moveAsset(tx, actor, asset, { type: "unpick", expectState: ["picked"], to: { state: "stored", locationId: to }, eventId: a.event_id, allocationId: a.id, idempotencyKey: input.idempotencyKey ? input.idempotencyKey + "#0" : null });
    } else {
      await moveEventBulk(tx, actor, a, qty, "picked", { state: "stored", locationId: to, eventId: null }, { type: "unpick", idempotencyKey: input.idempotencyKey });
    }
    await tx`UPDATE allocations SET qty_picked = qty_picked - ${qty}, version = version + 1, updated_at = now() WHERE id = ${a.id}`;
    return { duplicate: false, quantity: qty };
  }, sql);
}

// ---------------------------------------------------------------------------
// Dispatch
// ---------------------------------------------------------------------------

export async function dispatch(actor: Actor, input: Common & { quantity?: number }, sql = rootSql) {
  return inTransaction(async (tx) => {
    if (await alreadyApplied(tx, actor, input.idempotencyKey ? input.idempotencyKey + "#0" : null)) return { duplicate: true };
    const a = await lockAllocation(tx, actor, input.allocationId);
    if (a.event_status === "cancelled") throw new DomainError("This event is cancelled; un-pick the items instead.", "conflict");
    const qty = checkQty(a, input.quantity ?? a.qty_picked - a.qty_dispatched, a.qty_picked - a.qty_dispatched, "dispatched (pick it first)");
    if (a.asset_id) {
      const asset = await lockAsset(tx, actor, a.asset_id);
      await moveAsset(tx, actor, asset, { type: "dispatch", expectState: ["picked"], to: { state: "dispatched", eventId: a.event_id }, eventId: a.event_id, allocationId: a.id, idempotencyKey: input.idempotencyKey ? input.idempotencyKey + "#0" : null });
    } else {
      await moveEventBulk(tx, actor, a, qty, "picked", { state: "dispatched", locationId: null, eventId: a.event_id }, { type: "dispatch", idempotencyKey: input.idempotencyKey });
    }
    await tx`UPDATE allocations SET qty_dispatched = qty_dispatched + ${qty}, version = version + 1, updated_at = now() WHERE id = ${a.id}`;
    await eventProgress(tx, a.event_id);
    return { duplicate: false, quantity: qty };
  }, sql);
}

// ---------------------------------------------------------------------------
// Returns, put-away, consumption, missing
// ---------------------------------------------------------------------------

/**
 * Receive items back (condition checked on receipt).
 *  - good + putAway (and `toLocationId` is home or omitted): straight back on the shelf.
 *  - good otherwise: awaiting put-away where they were received.
 *  - damaged / faulty / incomplete: quarantined where received; never available until released.
 */
export async function receiveReturn(
  actor: Actor,
  input: Common & { quantity?: number; condition?: Condition; toLocationId?: string | null; putAway?: boolean; note?: string | null },
  sql = rootSql,
) {
  const condition = input.condition ?? "good";
  if (condition !== "good" && !input.note?.trim()) throw new DomainError("Describe what is wrong with it.");
  return inTransaction(async (tx) => {
    if (await alreadyApplied(tx, actor, input.idempotencyKey ? input.idempotencyKey + "#0" : null)) return { duplicate: true };
    const a = await lockAllocation(tx, actor, input.allocationId);
    const out = a.qty_dispatched - a.qty_returned - a.qty_consumed - a.qty_missing;
    const qty = checkQty(a, input.quantity ?? out, out, "returned");
    const loc = input.toLocationId ?? a.pool_location_id;
    await assertLocation(tx, actor, loc);
    const straightHome = condition === "good" && input.putAway === true && loc === a.pool_location_id;
    const to = condition !== "good"
      ? { state: "quarantined" as const, locationId: loc, eventId: null }
      : { state: "awaiting_putaway" as const, locationId: loc, eventId: a.event_id };
    const reason = input.note?.trim() || null;
    if (a.asset_id) {
      const asset = await lockAsset(tx, actor, a.asset_id);
      await moveAsset(tx, actor, asset, { type: "return", expectState: ["dispatched"], to, condition, reason, eventId: a.event_id, allocationId: a.id, idempotencyKey: input.idempotencyKey ? input.idempotencyKey + "#0" : null });
      if (straightHome) {
        const again = await lockAsset(tx, actor, a.asset_id);
        await moveAsset(tx, actor, again, { type: "put_away", expectState: ["awaiting_putaway"], to: { state: "stored", locationId: loc }, eventId: a.event_id, allocationId: a.id, idempotencyKey: input.idempotencyKey ? input.idempotencyKey + "#putaway" : null });
      }
    } else {
      await moveEventBulk(tx, actor, a, qty, "dispatched", to, { type: "return", condition, reason, idempotencyKey: input.idempotencyKey });
      if (straightHome)
        await moveEventBulk(tx, actor, a, qty, "awaiting_putaway", { state: "stored", locationId: loc, eventId: null }, { type: "put_away", idempotencyKey: input.idempotencyKey ? input.idempotencyKey + "-pa" : null });
    }
    await tx`UPDATE allocations SET qty_returned = qty_returned + ${qty},
             qty_damaged = qty_damaged + ${condition === "good" ? 0 : qty},
             qty_put_away = qty_put_away + ${straightHome ? qty : 0}, version = version + 1, updated_at = now() WHERE id = ${a.id}`;
    if (condition !== "good") {
      await audit(tx, actor, "event", a.event_id, "return.damaged", `${qty} × ${a.product_name} returned ${condition}: ${reason}`);
      // Every quarantine has an issue to track the repair; its stock sits where it was received.
      await createIssueTx(tx, actor, {
        productId: a.product_id, assetId: a.asset_id, homeLocationId: a.pool_location_id, quantity: qty, kind: condition,
        description: reason ?? condition, heldState: "quarantined", stockLocationId: loc, eventId: a.event_id, allocationId: a.id,
      });
    }
    await eventProgress(tx, a.event_id);
    return { duplicate: false, quantity: qty, putAway: straightHome };
  }, sql);
}

/**
 * Confirm returned items are stored. In their home location = put away.
 * Anywhere else is recorded truthfully: stored there, shown as "not in home location".
 */
export async function putAway(actor: Actor, input: Common & { quantity?: number; toLocationId?: string | null }, sql = rootSql) {
  return inTransaction(async (tx) => {
    if (await alreadyApplied(tx, actor, input.idempotencyKey ? input.idempotencyKey + "#0" : null)) return { duplicate: true };
    const a = await lockAllocation(tx, actor, input.allocationId);
    const waiting = a.qty_returned - a.qty_put_away - a.qty_damaged;
    const qty = checkQty(a, input.quantity ?? waiting, waiting, "put away");
    const loc = input.toLocationId ?? a.pool_location_id;
    await assertLocation(tx, actor, loc);
    const atHome = loc === a.pool_location_id;
    const reason = atHome ? null : "Put away somewhere other than its home location";
    if (a.asset_id) {
      const asset = await lockAsset(tx, actor, a.asset_id);
      await moveAsset(tx, actor, asset, { type: atHome ? "put_away" : "relocate", expectState: ["awaiting_putaway"], to: { state: "stored", locationId: loc }, reason, eventId: a.event_id, allocationId: a.id, idempotencyKey: input.idempotencyKey ? input.idempotencyKey + "#0" : null });
    } else {
      await moveEventBulk(tx, actor, a, qty, "awaiting_putaway", { state: "stored", locationId: loc, eventId: null }, { type: "put_away", reason, idempotencyKey: input.idempotencyKey });
    }
    // The event's part is done either way; misplaced stock is tracked by location, not by the event.
    await tx`UPDATE allocations SET qty_put_away = qty_put_away + ${qty}, version = version + 1, updated_at = now() WHERE id = ${a.id}`;
    return { duplicate: false, quantity: qty, atHome };
  }, sql);
}

/** Consumables used up at the event: they leave stock and are not expected back. */
export async function consume(actor: Actor, input: Common & { quantity: number }, sql = rootSql) {
  return inTransaction(async (tx) => {
    if (await alreadyApplied(tx, actor, input.idempotencyKey ? input.idempotencyKey + "#0" : null)) return { duplicate: true };
    const a = await lockAllocation(tx, actor, input.allocationId);
    if (a.tracking_type !== "consumable") throw new DomainError(`${a.product_name} is not a consumable. Return it or mark it missing instead.`);
    const out = a.qty_dispatched - a.qty_returned - a.qty_consumed - a.qty_missing;
    const qty = checkQty(a, input.quantity, out, "marked as used");
    await moveEventBulk(tx, actor, a, qty, "dispatched", null, { type: "consume", reason: "Used at event", idempotencyKey: input.idempotencyKey });
    await tx`UPDATE allocations SET qty_consumed = qty_consumed + ${qty}, version = version + 1, updated_at = now() WHERE id = ${a.id}`;
    await eventProgress(tx, a.event_id);
    return { duplicate: false, quantity: qty };
  }, sql);
}

export async function markMissing(actor: Actor, input: Common & { quantity?: number; note: string }, sql = rootSql) {
  if (!input.note?.trim()) throw new DomainError("Say what is known (where it was last seen, who had it).");
  return inTransaction(async (tx) => {
    if (await alreadyApplied(tx, actor, input.idempotencyKey ? input.idempotencyKey + "#0" : null)) return { duplicate: true };
    const a = await lockAllocation(tx, actor, input.allocationId);
    const out = a.qty_dispatched - a.qty_returned - a.qty_consumed - a.qty_missing;
    const qty = checkQty(a, input.quantity ?? out, out, "marked missing");
    if (a.asset_id) {
      const asset = await lockAsset(tx, actor, a.asset_id);
      await moveAsset(tx, actor, asset, { type: "mark_missing", expectState: ["dispatched"], to: { state: "missing", eventId: a.event_id }, reason: input.note, eventId: a.event_id, allocationId: a.id, idempotencyKey: input.idempotencyKey ? input.idempotencyKey + "#0" : null });
    } else {
      await moveEventBulk(tx, actor, a, qty, "dispatched", { state: "missing", locationId: null, eventId: a.event_id }, { type: "mark_missing", reason: input.note, idempotencyKey: input.idempotencyKey });
    }
    await tx`UPDATE allocations SET qty_missing = qty_missing + ${qty}, version = version + 1, updated_at = now() WHERE id = ${a.id}`;
    await audit(tx, actor, "event", a.event_id, "missing", `${qty} × ${a.product_name} marked missing: ${input.note}`);
    await createIssueTx(tx, actor, {
      productId: a.product_id, assetId: a.asset_id, homeLocationId: a.pool_location_id, quantity: qty, kind: "missing",
      description: input.note, heldState: "missing", eventId: a.event_id, allocationId: a.id,
    });
    await eventProgress(tx, a.event_id);
    return { duplicate: false, quantity: qty };
  }, sql);
}

/** Missing items turn up: they come back as returned (awaiting put-away where found). */
export async function found(actor: Actor, input: Common & { quantity?: number; toLocationId?: string | null }, sql = rootSql) {
  return inTransaction(async (tx) => {
    if (await alreadyApplied(tx, actor, input.idempotencyKey ? input.idempotencyKey + "#0" : null)) return { duplicate: true };
    const a = await lockAllocation(tx, actor, input.allocationId);
    const qty = checkQty(a, input.quantity ?? a.qty_missing, a.qty_missing, "marked found");
    const loc = input.toLocationId ?? a.pool_location_id;
    await assertLocation(tx, actor, loc);
    if (a.asset_id) {
      const asset = await lockAsset(tx, actor, a.asset_id);
      await moveAsset(tx, actor, asset, { type: "found", expectState: ["missing"], to: { state: "awaiting_putaway", locationId: loc, eventId: a.event_id }, eventId: a.event_id, allocationId: a.id, idempotencyKey: input.idempotencyKey ? input.idempotencyKey + "#0" : null });
    } else {
      await moveEventBulk(tx, actor, a, qty, "missing", { state: "awaiting_putaway", locationId: loc, eventId: a.event_id }, { type: "found", idempotencyKey: input.idempotencyKey });
    }
    await tx`UPDATE allocations SET qty_missing = qty_missing - ${qty}, qty_returned = qty_returned + ${qty}, version = version + 1, updated_at = now() WHERE id = ${a.id}`;
    await resolveFoundForAllocationTx(tx, actor, a.id);
    return { duplicate: false, quantity: qty };
  }, sql);
}

// ---------------------------------------------------------------------------
// Reconciliation and closing
// ---------------------------------------------------------------------------

export async function reconciliation(q: Tx | typeof rootSql, actor: Actor, eventId: string) {
  const rows = await q<{
    product_id: string; name: string; tracking_type: string; quantity: number; picked: number; dispatched: number; returned: number;
    put_away: number; consumed: number; missing: number; damaged: number;
  }[]>`
    SELECT a.product_id, p.name, p.tracking_type, sum(a.quantity) AS quantity, sum(a.qty_picked) AS picked, sum(a.qty_dispatched) AS dispatched,
      sum(a.qty_returned) AS returned, sum(a.qty_put_away) AS put_away, sum(a.qty_consumed) AS consumed, sum(a.qty_missing) AS missing, sum(a.qty_damaged) AS damaged
    FROM allocations a JOIN products p ON p.id = a.product_id
    WHERE a.event_id = ${eventId} AND a.organisation_id = ${actor.organisationId} AND (a.status <> 'released' OR a.qty_picked > 0)
    GROUP BY a.product_id, p.name, p.tracking_type ORDER BY p.name`;
  const lines = rows.map((r) => {
    const x = Object.fromEntries(Object.entries(r).map(([k, v]) => [k, typeof v === "string" && k !== "name" && k !== "product_id" && k !== "tracking_type" ? n(v) : v])) as typeof r;
    const outstanding = round3(n(x.dispatched) - n(x.returned) - n(x.consumed) - n(x.missing));
    const awaitingPutAway = round3(n(x.returned) - n(x.put_away) - n(x.damaged));
    const pickedNotSent = round3(n(x.picked) - n(x.dispatched));
    return { ...x, outstanding, awaitingPutAway, pickedNotSent };
  });
  // One-off items have no stock behind them, but the event isn't finished while any are out or lost.
  const [x] = await q<{ picked: number; sent: number; missing: number }[]>`
    SELECT coalesce(sum(quantity) FILTER (WHERE status = 'picked'), 0)::int AS picked, coalesce(sum(quantity) FILTER (WHERE status = 'sent'), 0)::int AS sent,
      coalesce(sum(quantity) FILTER (WHERE status = 'missing'), 0)::int AS missing
    FROM event_extras WHERE event_id = ${eventId} AND organisation_id = ${actor.organisationId}`;
  const sum = (k: "outstanding" | "awaitingPutAway" | "pickedNotSent") => round3(lines.reduce((s, l) => s + l[k], 0));
  const totals = {
    outstanding: sum("outstanding") + x.sent, awaitingPutAway: sum("awaitingPutAway"), pickedNotSent: sum("pickedNotSent") + x.picked,
    missing: x.missing + round3(lines.reduce((s, l) => s + n(l.missing), 0)), damaged: round3(lines.reduce((s, l) => s + n(l.damaged), 0)),
  };
  const clean = totals.outstanding === 0 && totals.awaitingPutAway === 0 && totals.pickedNotSent === 0 && totals.missing === 0;
  return { lines, totals, clean };
}

/**
 * Close an event. Allowed when everything is back and put away (missing or
 * damaged items must be explained), otherwise only by an authorised user with a
 * written exception, which stays on the event.
 */
export async function closeEvent(actor: Actor & { canOverride: boolean }, input: { eventId: string; exception?: string | null }, sql = rootSql) {
  return inTransaction(async (tx) => {
    const [e] = await tx`SELECT status, name FROM events WHERE id = ${input.eventId} AND organisation_id = ${actor.organisationId} FOR UPDATE`;
    if (!e) throw new DomainError("Event not found.", "not_found");
    if (e.status === "closed") throw new DomainError("This event is already closed.", "conflict");
    const r = await reconciliation(tx, actor, input.eventId);
    const note = input.exception?.trim() || null;
    if (!r.clean) {
      if (!actor.canOverride)
        throw new DomainError("Items are still out, missing, picked or awaiting put-away. An authorised user can close with a documented exception.", "conflict");
      if (!note) throw new DomainError("Explain why the event is being closed with items unresolved.");
    }
    await tx`UPDATE allocations SET status = 'released', updated_at = now(), version = version + 1
             WHERE event_id = ${input.eventId} AND status <> 'released' AND qty_picked = 0`;
    await tx`UPDATE events SET status = 'closed', close_exception = ${note}, version = version + 1 WHERE id = ${input.eventId}`;
    await audit(tx, actor, "event", input.eventId, "close",
      r.clean ? "Closed: everything returned and put away" : `Closed with exception: ${note}`, r.totals);
  }, sql);
}
