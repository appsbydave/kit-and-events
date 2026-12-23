/**
 * Scanning on an event's Pick & Dispatch and Returns tabs.
 * A scan finds this event's matching reservation line(s) and records the same
 * step the tick list would: picking (never sending out: that stays one deliberate
 * press of "Send out"), or receiving back onto its home shelf.
 * - An asset tag picks / returns that one item.
 * - An equipment label (one per type of kit, e.g. a box of cables) picks everything
 *   of that type still to pick, or returns everything of that type still out. The
 *   tick list can then adjust it ("Put back", partial return forms).
 */
import { sql as rootSql } from "@/server/db";
import { DomainError } from "@/server/errors";
import type { Actor } from "./inventory";
import { pick, receiveReturn } from "./operations";
import { resolveCode } from "./scan";

export type ScanMode = "pick" | "return";
export type ScanOutcome = { message: string; done: number; name: string };

type Line = { id: string; quantity: number; qty_picked: number; qty_dispatched: number; qty_returned: number; qty_consumed: number; qty_missing: number; name: string; unit: string | null };

const n = (v: unknown) => Number(v ?? 0);
const fmt = (q: number, unit: string | null) => `${Number.isInteger(q) ? q : q.toFixed(2)}${unit && unit !== "each" ? ` ${unit}` : ""}`;

export async function scanForEvent(actor: Actor, input: { eventId: string; code: string; mode: ScanMode; idempotencyKey: string }, sql = rootSql): Promise<ScanOutcome> {
  const r = await resolveCode(actor, input.code, sql);
  if (r.type === "unknown") throw new DomainError(`Nothing has the code “${r.code}”. Check the label, or tick it on the list.`, "not_found");
  if (r.type === "location") throw new DomainError(`That's the label for ${r.crumb}, not an item.`);

  const lines = (await sql`
    SELECT a.id, a.quantity, a.qty_picked, a.qty_dispatched, a.qty_returned, a.qty_consumed, a.qty_missing, p.name, p.unit
    FROM allocations a JOIN products p ON p.id = a.product_id JOIN events e ON e.id = a.event_id
    WHERE a.event_id = ${input.eventId} AND e.organisation_id = ${actor.organisationId} AND a.status <> 'released'
      AND ${r.type === "asset" ? sql`a.asset_id = ${r.assetId}` : sql`a.product_id = ${r.productId} AND a.asset_id IS NULL`}
    ORDER BY a.created_at`).map((l) => ({ ...l, quantity: n(l.quantity), qty_picked: n(l.qty_picked), qty_dispatched: n(l.qty_dispatched),
      qty_returned: n(l.qty_returned), qty_consumed: n(l.qty_consumed), qty_missing: n(l.qty_missing) })) as Line[];
  const name = r.type === "asset" ? `${r.productName} ${r.assetCode}` : r.productName;
  if (!lines.length) throw new DomainError(`${name} isn't on this event's kit list.`, "not_found");

  const remaining = (l: Line) => input.mode === "pick" ? l.quantity - l.qty_picked : l.qty_dispatched - l.qty_returned - l.qty_consumed - l.qty_missing;
  const todo = lines.filter((l) => remaining(l) > 0);
  if (!todo.length) {
    if (input.mode === "pick") throw new DomainError(`${name} is already picked.`, "conflict");
    const sent = lines.some((l) => l.qty_dispatched > 0);
    throw new DomainError(sent ? `${name} is already back.` : `${name} hasn't been sent out, so there's nothing to receive.`, "conflict");
  }

  let total = 0;
  for (const l of todo) {
    // One key per line, so a repeated scan (or a double press) is only applied once.
    const key = `${input.idempotencyKey}:${l.id}`;
    const res = input.mode === "pick"
      ? await pick(actor, { allocationId: l.id, idempotencyKey: key }, sql)
      : await receiveReturn(actor, { allocationId: l.id, idempotencyKey: key, condition: "good", putAway: true }, sql);
    total += res.duplicate ? 0 : (res.quantity ?? remaining(l));
  }
  const unit = todo[0].unit;
  const what = r.type === "asset" ? name : `${fmt(total, unit)} × ${name}`;
  return {
    done: total, name,
    message: total === 0 ? `${name}: already recorded` : input.mode === "pick" ? `✓ Picked ${what}` : `✓ ${what} back on the shelf`,
  };
}
