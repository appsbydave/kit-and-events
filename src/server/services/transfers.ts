/**
 * Transfers between sites or storage locations.
 *
 *   planned → in_transit → received → put_away        (or planned → cancelled)
 *
 * While in transit, stock is in state 'in_transit' with no location, so it is
 * never counted as available at both ends. Its home stays the same, so a
 * temporary transfer leaves it "stored away from home" at the destination.
 * A permanent transfer changes the home at put-away ('home_change' movement).
 */
import { z } from "zod";
import { sql as rootSql } from "@/server/db";
import { DomainError } from "@/server/errors";
import { round3 } from "./availability-core";
import { alreadyApplied, inTransaction, lockAsset, moveAsset, moveBulk, writeMovement, type Actor, type Tx } from "./inventory";
import { audit } from "./reservations";

export const TRANSFER_STATUS_LABELS: Record<string, string> = {
  planned: "Planned", in_transit: "In transit", received: "Received, awaiting put-away", put_away: "Put away", cancelled: "Cancelled",
};

export const transferSchema = z.object({
  productId: z.string().uuid(),
  assetId: z.string().uuid().nullish(),
  homeLocationId: z.string().uuid().nullish(),   // bulk: which pool
  fromLocationId: z.string().uuid().nullish(),   // bulk: where it is now (defaults to the pool's home)
  quantity: z.coerce.number().positive("Quantity must be greater than zero.").optional(),
  toLocationId: z.string().uuid({ message: "Choose where it's going." }),
  permanent: z.boolean().default(false),
  requestedDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullish(),
  expectedArrival: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullish(),
  responsibleId: z.string().uuid().nullish(),
  notes: z.string().trim().max(2000).nullish(),
});

async function activeLocation(tx: Tx, actor: Actor, id: string) {
  const [l] = await tx<{ id: string; name: string; is_archived: boolean }[]>`
    SELECT id, name, is_archived FROM locations WHERE id = ${id} AND organisation_id = ${actor.organisationId}`;
  if (!l) throw new DomainError("Location not found.", "not_found");
  if (l.is_archived) throw new DomainError(`${l.name} is archived.`);
  return l;
}

/** Plan a transfer. Nothing moves yet; the stock must exist in store at the source. */
export async function planTransfer(actor: Actor, raw: z.input<typeof transferSchema>, sql = rootSql) {
  const v = transferSchema.parse(raw);
  return inTransaction(async (tx) => {
    const [p] = await tx<{ tracking_type: string; name: string; allows_decimal: boolean }[]>`
      SELECT tracking_type, name, allows_decimal FROM products WHERE id = ${v.productId} AND organisation_id = ${actor.organisationId}`;
    if (!p) throw new DomainError("Equipment not found.", "not_found");
    await activeLocation(tx, actor, v.toLocationId);
    let home: string, from: string, qty: number;
    if (p.tracking_type === "serialised") {
      if (!v.assetId) throw new DomainError("Choose which asset.");
      const a = await lockAsset(tx, actor, v.assetId);
      if (a.product_id !== v.productId) throw new DomainError("That asset is not this equipment.");
      if (a.state !== "stored" || !a.current_location_id) throw new DomainError(`${a.asset_code} isn't in store (it's ${a.state.replace(/_/g, " ")}).`, "conflict");
      const [open] = await tx`SELECT reference FROM transfers WHERE asset_id = ${a.id} AND status IN ('planned', 'in_transit', 'received')`;
      if (open) throw new DomainError(`${a.asset_code} is already on transfer ${open.reference}.`, "conflict");
      home = a.home_location_id; from = a.current_location_id; qty = 1;
    } else {
      if (!v.homeLocationId) throw new DomainError("Choose which stock.");
      home = v.homeLocationId; from = v.fromLocationId ?? v.homeLocationId; qty = round3(v.quantity ?? 0);
      if (!(qty > 0)) throw new DomainError("Quantity must be greater than zero.");
      if (!p.allows_decimal && !Number.isInteger(qty)) throw new DomainError(`${p.name} is counted in whole units.`);
      const [b] = await tx<{ q: number }[]>`SELECT coalesce(sum(quantity), 0)::float8 AS q FROM stock_balances
        WHERE product_id = ${v.productId} AND home_location_id = ${home} AND current_location_id = ${from} AND state = 'stored' AND custody_event_id IS NULL`;
      if (Number(b.q) < qty) throw new DomainError(`Only ${Number(b.q)} of ${p.name} is stored there.`, "conflict");
    }
    if (from === v.toLocationId) throw new DomainError("It's already there: choose a different destination.");
    const [{ n }] = await tx<{ n: string }[]>`SELECT nextval('transfer_reference_seq')::text AS n`;
    const reference = `TR-${n.padStart(5, "0")}`;
    const [t] = await tx<{ id: string }[]>`
      INSERT INTO transfers (organisation_id, reference, product_id, asset_id, home_location_id, quantity, from_location_id, to_location_id,
        permanent, requested_date, expected_arrival, responsible_id, notes, created_by)
      VALUES (${actor.organisationId}, ${reference}, ${v.productId}, ${v.assetId ?? null}, ${home}, ${qty}, ${from}, ${v.toLocationId},
        ${v.permanent}, ${v.requestedDate ?? null}, ${v.expectedArrival ?? null}, ${v.responsibleId ?? null}, ${v.notes ?? null}, ${actor.id})
      RETURNING id`;
    await audit(tx, actor, "transfer", t.id, "transfer.plan", `${reference} planned: ${qty} × ${p.name}${v.permanent ? " (permanent move)" : ""}`);
    return { id: t.id, reference };
  }, sql);
}

interface TransferRow {
  id: string; reference: string; product_id: string; asset_id: string | null; home_location_id: string; quantity: number;
  from_location_id: string; to_location_id: string; put_away_location_id: string | null; permanent: boolean; status: string;
}

async function lockTransfer(tx: Tx, actor: Actor, id: string, expect: string): Promise<TransferRow> {
  const [t] = await tx<TransferRow[]>`SELECT * FROM transfers WHERE id = ${id} AND organisation_id = ${actor.organisationId} FOR UPDATE`;
  if (!t) throw new DomainError("Transfer not found.", "not_found");
  if (t.status !== expect) throw new DomainError(`${t.reference} is ${TRANSFER_STATUS_LABELS[t.status].toLowerCase()}, so that step isn't possible.`, "conflict");
  t.quantity = Number(t.quantity);
  return t;
}

type Step = { transferId: string; idempotencyKey?: string | null };

export async function dispatchTransfer(actor: Actor, input: Step, sql = rootSql) {
  return inTransaction(async (tx) => {
    if (await alreadyApplied(tx, actor, input.idempotencyKey)) return { duplicate: true };
    const t = await lockTransfer(tx, actor, input.transferId, "planned");
    const m = { type: "transfer_dispatch" as const, transferId: t.id, reason: `${t.reference} sent`, idempotencyKey: input.idempotencyKey };
    if (t.asset_id) {
      const a = await lockAsset(tx, actor, t.asset_id);
      if (a.current_location_id !== t.from_location_id) throw new DomainError(`${a.asset_code} is no longer where the transfer starts.`, "conflict");
      await moveAsset(tx, actor, a, { ...m, expectState: ["stored"], to: { state: "in_transit" } });
    } else {
      await moveBulk(tx, actor, { ...m, productId: t.product_id, homeLocationId: t.home_location_id, quantity: t.quantity,
        from: { state: "stored", locationId: t.from_location_id }, to: { state: "in_transit" } });
    }
    await tx`UPDATE transfers SET status = 'in_transit', dispatched_at = now(), version = version + 1 WHERE id = ${t.id}`;
    await audit(tx, actor, "transfer", t.id, "transfer.dispatch", `${t.reference} sent`);
    return { duplicate: false };
  }, sql);
}

export async function receiveTransfer(actor: Actor, input: Step, sql = rootSql) {
  return inTransaction(async (tx) => {
    if (await alreadyApplied(tx, actor, input.idempotencyKey)) return { duplicate: true };
    const t = await lockTransfer(tx, actor, input.transferId, "in_transit");
    const m = { type: "transfer_receive" as const, transferId: t.id, reason: `${t.reference} received`, idempotencyKey: input.idempotencyKey };
    const to = { state: "awaiting_putaway" as const, locationId: t.to_location_id };
    if (t.asset_id) await moveAsset(tx, actor, await lockAsset(tx, actor, t.asset_id), { ...m, expectState: ["in_transit"], to });
    else await moveBulk(tx, actor, { ...m, productId: t.product_id, homeLocationId: t.home_location_id, quantity: t.quantity, from: { state: "in_transit" }, to });
    await tx`UPDATE transfers SET status = 'received', received_at = now(), version = version + 1 WHERE id = ${t.id}`;
    await audit(tx, actor, "transfer", t.id, "transfer.receive", `${t.reference} received`);
    return { duplicate: false };
  }, sql);
}

/** Put the received stock away at the destination (or a place inside it). A permanent transfer makes that its new home. */
export async function putAwayTransfer(actor: Actor, input: Step & { locationId?: string | null }, sql = rootSql) {
  return inTransaction(async (tx) => {
    if (await alreadyApplied(tx, actor, input.idempotencyKey)) return { duplicate: true };
    const t = await lockTransfer(tx, actor, input.transferId, "received");
    const loc = input.locationId ?? t.to_location_id;
    await activeLocation(tx, actor, loc);
    const key = input.idempotencyKey;
    const to = { state: "stored" as const, locationId: loc };
    if (t.asset_id) {
      const a = await lockAsset(tx, actor, t.asset_id);
      await moveAsset(tx, actor, a, { type: "put_away", transferId: t.id, expectState: ["awaiting_putaway"], to, reason: `${t.reference} put away`, idempotencyKey: key });
      if (t.permanent) {
        await tx`UPDATE assets SET home_location_id = ${loc}, version = version + 1, updated_at = now() WHERE id = ${a.id}`;
        await writeMovement(tx, actor, { type: "home_change", productId: t.product_id, assetId: a.id, quantity: 1, homeLocationId: loc,
          from: { state: "stored", locationId: loc }, to, transferId: t.id, reason: `${t.reference}: permanent move, home changed`, idempotencyKey: key ? key + "#home" : null });
      }
    } else {
      await moveBulk(tx, actor, { type: "put_away", transferId: t.id, productId: t.product_id, homeLocationId: t.home_location_id, quantity: t.quantity,
        from: { state: "awaiting_putaway", locationId: t.to_location_id }, to, reason: `${t.reference} put away`, idempotencyKey: key });
      if (t.permanent) {
        // Moves the quantity from the old home's pool into the new home's pool (two ledger lines, same transfer).
        await moveBulk(tx, actor, { type: "home_change", transferId: t.id, productId: t.product_id, homeLocationId: t.home_location_id, quantity: t.quantity,
          from: to, to: null, reason: `${t.reference}: permanent move, leaves old home`, idempotencyKey: key ? key + "#out" : null });
        await moveBulk(tx, actor, { type: "home_change", transferId: t.id, productId: t.product_id, homeLocationId: loc, quantity: t.quantity,
          from: null, to, reason: `${t.reference}: permanent move, new home`, idempotencyKey: key ? key + "#in" : null });
      }
    }
    await tx`UPDATE transfers SET status = 'put_away', put_away_at = now(), put_away_location_id = ${loc}, version = version + 1 WHERE id = ${t.id}`;
    await audit(tx, actor, "transfer", t.id, "transfer.putaway", `${t.reference} put away${t.permanent ? "; home location changed" : ""}`);
    return { duplicate: false };
  }, sql);
}

export async function cancelTransfer(actor: Actor, input: Step & { reason: string }, sql = rootSql) {
  if (!input.reason?.trim()) throw new DomainError("Say why it's cancelled.");
  return inTransaction(async (tx) => {
    const t = await lockTransfer(tx, actor, input.transferId, "planned");
    await tx`UPDATE transfers SET status = 'cancelled', cancelled_at = now(), notes = concat_ws(E'\n', notes, ${"Cancelled: " + input.reason.trim()}::text), version = version + 1 WHERE id = ${t.id}`;
    await audit(tx, actor, "transfer", t.id, "transfer.cancel", `${t.reference} cancelled: ${input.reason.trim()}`);
    return { duplicate: false };
  }, sql);
}
