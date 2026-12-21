/**
 * Inventory transaction service. The ONLY code that changes stock_balances,
 * assets.state/current_location and writes inventory_movements. Every public
 * function runs inside a database transaction and appends ledger entries.
 */
import type postgres from "postgres";
import { sql as rootSql } from "@/server/db";
import { DomainError, translatePgError } from "@/server/errors";

export type Tx = postgres.TransactionSql;
export interface Actor {
  id: string;
  organisationId: string;
}

export type StockState =
  | "stored"
  | "picked"
  | "dispatched"
  | "in_transit"
  | "awaiting_inspection"
  | "awaiting_putaway"
  | "quarantined"
  | "missing";

export type MovementType =
  | "intake" | "correction" | "relocate" | "home_change" | "pick" | "unpick" | "dispatch" | "return"
  | "inspect" | "put_away" | "consume" | "mark_missing" | "found" | "quarantine" | "release"
  | "transfer_dispatch" | "transfer_receive" | "write_off" | "dispose";

/** Where a quantity of a pool sits: a physical location, or an event's custody. */
export interface Place {
  state: StockState;
  locationId?: string | null;
  eventId?: string | null;
}

export interface MovementInput {
  type: MovementType;
  productId: string;
  assetId?: string | null;
  quantity: number;
  homeLocationId?: string | null;
  from?: Place | null;
  to?: Place | null;
  eventId?: string | null;
  allocationId?: string | null;
  transferId?: string | null;
  issueId?: string | null;
  condition?: "good" | "damaged" | "faulty" | "incomplete" | null;
  reason?: string | null;
  idempotencyKey?: string | null;
}

/** Run `fn` in a transaction, translating constraint errors into DomainErrors. */
export async function inTransaction<T>(fn: (tx: Tx) => Promise<T>, sql = rootSql): Promise<T> {
  try {
    return (await sql.begin(fn)) as T;
  } catch (e) {
    throw translatePgError(e);
  }
}

/**
 * Returns true if a movement with this idempotency key already exists, i.e. the
 * request is a retry/double-click and must not be applied again.
 * Takes an advisory lock on the key so two concurrent retries serialise.
 */
export async function alreadyApplied(tx: Tx, actor: Actor, key: string | null | undefined): Promise<boolean> {
  if (!key) return false;
  await tx`SELECT pg_advisory_xact_lock(hashtextextended(${actor.organisationId + ":" + key}, 0))`;
  const r = await tx`SELECT 1 FROM inventory_movements WHERE organisation_id = ${actor.organisationId} AND idempotency_key = ${key} LIMIT 1`;
  return r.length > 0;
}

export async function writeMovement(tx: Tx, actor: Actor, m: MovementInput, keySuffix = "") {
  const [row] = await tx<{ id: string }[]>`
    INSERT INTO inventory_movements (
      organisation_id, movement_type, product_id, asset_id, quantity, home_location_id,
      from_location_id, to_location_id, from_state, to_state, event_id, allocation_id,
      transfer_id, issue_id, condition, reason, user_id, idempotency_key)
    VALUES (
      ${actor.organisationId}, ${m.type}, ${m.productId}, ${m.assetId ?? null}, ${m.quantity},
      ${m.homeLocationId ?? null}, ${m.from?.locationId ?? null}, ${m.to?.locationId ?? null},
      ${m.from?.state ?? null}, ${m.to?.state ?? null}, ${m.eventId ?? null}, ${m.allocationId ?? null},
      ${m.transferId ?? null}, ${m.issueId ?? null}, ${m.condition ?? null}, ${m.reason ?? null},
      ${actor.id}, ${m.idempotencyKey ? m.idempotencyKey + keySuffix : null})
    RETURNING id`;
  return row.id;
}

// ---------------------------------------------------------------------------
// Bulk / consumable balances
// ---------------------------------------------------------------------------

async function addToBalance(tx: Tx, actor: Actor, productId: string, homeLocationId: string, place: Place, qty: number) {
  await tx`
    INSERT INTO stock_balances (organisation_id, product_id, home_location_id, current_location_id, custody_event_id, state, quantity)
    VALUES (${actor.organisationId}, ${productId}, ${homeLocationId}, ${place.locationId ?? null}, ${place.eventId ?? null}, ${place.state}, ${qty})
    ON CONFLICT (product_id, home_location_id, current_location_id, custody_event_id, state)
    DO UPDATE SET quantity = stock_balances.quantity + EXCLUDED.quantity`;
}

async function takeFromBalance(tx: Tx, productId: string, homeLocationId: string, place: Place, qty: number) {
  const r = await tx`
    UPDATE stock_balances SET quantity = quantity - ${qty}
    WHERE product_id = ${productId} AND home_location_id = ${homeLocationId}
      AND current_location_id IS NOT DISTINCT FROM ${place.locationId ?? null}
      AND custody_event_id IS NOT DISTINCT FROM ${place.eventId ?? null}
      AND state = ${place.state} AND quantity >= ${qty}
    RETURNING id`;
  if (r.length === 0)
    throw new DomainError(`Not enough stock in that state/location to move ${qty}.`, "conflict");
  // Tidy empty rows (balances are a projection of the ledger; zero rows carry no history).
  await tx`DELETE FROM stock_balances WHERE id = ${r[0].id} AND quantity = 0`;
}

/**
 * Move a quantity of a bulk/consumable pool between places (or into/out of stock
 * when from/to is null) and record the ledger entry. Caller must be in a transaction.
 */
export async function moveBulk(tx: Tx, actor: Actor, m: MovementInput & { homeLocationId: string }) {
  if (!(m.quantity > 0)) throw new DomainError("Quantity must be greater than zero.");
  if (m.from) await takeFromBalance(tx, m.productId, m.homeLocationId, m.from, m.quantity);
  if (m.to) await addToBalance(tx, actor, m.productId, m.homeLocationId, m.to, m.quantity);
  return writeMovement(tx, actor, m);
}

// ---------------------------------------------------------------------------
// Serialised assets
// ---------------------------------------------------------------------------

export interface AssetRow {
  id: string;
  product_id: string;
  asset_code: string;
  home_location_id: string;
  current_location_id: string | null;
  custody_event_id: string | null;
  state: StockState;
  condition: "good" | "damaged" | "faulty" | "incomplete";
  retired_at: Date | null;
  version: number;
}

export async function lockAsset(tx: Tx, actor: Actor, assetId: string): Promise<AssetRow> {
  const [a] = await tx<AssetRow[]>`
    SELECT id, product_id, asset_code, home_location_id, current_location_id, custody_event_id, state, condition, retired_at, version
    FROM assets WHERE id = ${assetId} AND organisation_id = ${actor.organisationId} FOR UPDATE`;
  if (!a) throw new DomainError("Asset not found.", "not_found");
  return a;
}

/** Change an asset's place/state and append the ledger entry. */
export async function moveAsset(
  tx: Tx,
  actor: Actor,
  asset: AssetRow,
  m: Omit<MovementInput, "productId" | "assetId" | "quantity" | "from"> & { to: Place | null; expectState?: StockState[] },
) {
  if (asset.retired_at) throw new DomainError(`${asset.asset_code} has been written off or disposed.`, "conflict");
  if (m.expectState && !m.expectState.includes(asset.state))
    throw new DomainError(`${asset.asset_code} is currently '${asset.state.replace(/_/g, " ")}', so that action is not possible.`, "conflict");
  const from: Place = { state: asset.state, locationId: asset.current_location_id, eventId: asset.custody_event_id };
  if (m.to) {
    await tx`UPDATE assets SET state = ${m.to.state}, current_location_id = ${m.to.locationId ?? null},
             custody_event_id = ${m.to.eventId ?? null},
             condition = COALESCE(${m.condition ?? null}::asset_condition, condition),
             version = version + 1, updated_at = now()
             WHERE id = ${asset.id}`;
  } else {
    await tx`UPDATE assets SET retired_at = now(), retired_reason = ${m.reason ?? null}, version = version + 1, updated_at = now() WHERE id = ${asset.id}`;
  }
  return writeMovement(tx, actor, {
    ...m,
    productId: asset.product_id,
    assetId: asset.id,
    quantity: 1,
    homeLocationId: asset.home_location_id,
    from,
  });
}

// ---------------------------------------------------------------------------
// Intake, corrections, relocation (Phase 1)
// ---------------------------------------------------------------------------

async function product(tx: Tx, actor: Actor, productId: string) {
  const [p] = await tx<{ id: string; tracking_type: "serialised" | "bulk" | "consumable"; name: string }[]>`
    SELECT id, tracking_type, name FROM products WHERE id = ${productId} AND organisation_id = ${actor.organisationId}`;
  if (!p) throw new DomainError("Product not found.", "not_found");
  return p;
}

async function assertLocation(tx: Tx, actor: Actor, locationId: string) {
  const [l] = await tx`SELECT id, is_archived FROM locations WHERE id = ${locationId} AND organisation_id = ${actor.organisationId}`;
  if (!l) throw new DomainError("Location not found.", "not_found");
  if (l.is_archived) throw new DomainError("That location is archived.", "validation");
}

/** New bulk/consumable stock (or an opening balance from an import). */
export async function intakeBulk(
  actor: Actor,
  input: { productId: string; homeLocationId: string; quantity: number; reason?: string; idempotencyKey?: string },
  sql = rootSql,
) {
  return inTransaction(async (tx) => {
    if (await alreadyApplied(tx, actor, input.idempotencyKey)) return { duplicate: true };
    const p = await product(tx, actor, input.productId);
    if (p.tracking_type === "serialised") throw new DomainError("Add serialised equipment as individual assets.");
    await assertLocation(tx, actor, input.homeLocationId);
    await moveBulk(tx, actor, {
      type: "intake",
      productId: p.id,
      quantity: input.quantity,
      homeLocationId: input.homeLocationId,
      to: { state: "stored", locationId: input.homeLocationId },
      reason: input.reason ?? "New inventory",
      idempotencyKey: input.idempotencyKey,
    });
    return { duplicate: false };
  }, sql);
}

/** Register an individually tracked asset. */
export async function intakeAsset(
  actor: Actor,
  input: {
    productId: string;
    assetCode: string;
    serialNumber?: string | null;
    barcode?: string | null;
    homeLocationId: string;
    purchaseDate?: string | null;
    purchaseValue?: number | null;
    notes?: string | null;
    isDemo?: boolean;
    reason?: string;
  },
  sql = rootSql,
) {
  return inTransaction(async (tx) => {
    const p = await product(tx, actor, input.productId);
    if (p.tracking_type !== "serialised") throw new DomainError("Only serialised products have individual assets.");
    await assertLocation(tx, actor, input.homeLocationId);
    const [a] = await tx<{ id: string }[]>`
      INSERT INTO assets (organisation_id, product_id, asset_code, serial_number, barcode, home_location_id,
                          current_location_id, state, purchase_date, purchase_value, notes, is_demo)
      VALUES (${actor.organisationId}, ${p.id}, ${input.assetCode.trim()}, ${input.serialNumber || null},
              ${input.barcode || null}, ${input.homeLocationId}, ${input.homeLocationId}, 'stored',
              ${input.purchaseDate || null}, ${input.purchaseValue ?? null}, ${input.notes || null}, ${input.isDemo ?? false})
      RETURNING id`;
    await writeMovement(tx, actor, {
      type: "intake",
      productId: p.id,
      assetId: a.id,
      quantity: 1,
      homeLocationId: input.homeLocationId,
      to: { state: "stored", locationId: input.homeLocationId },
      reason: input.reason ?? "New inventory",
    });
    return a.id;
  }, sql);
}

/**
 * Audited stock correction for a bulk pool's stored quantity at its home location.
 * `delta` may be negative. A reason is mandatory.
 */
export async function correctBulk(
  actor: Actor,
  input: { productId: string; homeLocationId: string; delta: number; reason: string; idempotencyKey?: string },
  sql = rootSql,
) {
  if (!input.reason?.trim()) throw new DomainError("A reason is required for stock corrections.");
  if (!input.delta) throw new DomainError("Correction must change the quantity.");
  return inTransaction(async (tx) => {
    if (await alreadyApplied(tx, actor, input.idempotencyKey)) return { duplicate: true };
    const place: Place = { state: "stored", locationId: input.homeLocationId };
    await moveBulk(tx, actor, {
      type: "correction",
      productId: input.productId,
      homeLocationId: input.homeLocationId,
      quantity: Math.abs(input.delta),
      from: input.delta < 0 ? place : null,
      to: input.delta > 0 ? place : null,
      reason: input.reason,
      idempotencyKey: input.idempotencyKey,
    });
    return { duplicate: false };
  }, sql);
}

/**
 * Physically relocate stored stock within storage (does NOT change home location).
 * Moving it to its home location clears the "not in home location" flag.
 */
export async function relocate(
  actor: Actor,
  input: {
    productId: string;
    assetId?: string;
    homeLocationId?: string;
    fromLocationId?: string;
    toLocationId: string;
    quantity?: number;
    reason?: string;
    idempotencyKey?: string;
  },
  sql = rootSql,
) {
  return inTransaction(async (tx) => {
    if (await alreadyApplied(tx, actor, input.idempotencyKey)) return { duplicate: true };
    await assertLocation(tx, actor, input.toLocationId);
    if (input.assetId) {
      const a = await lockAsset(tx, actor, input.assetId);
      await moveAsset(tx, actor, a, {
        type: "relocate",
        to: { state: a.state, locationId: input.toLocationId },
        expectState: ["stored", "quarantined", "awaiting_putaway", "awaiting_inspection"],
        reason: input.reason,
        idempotencyKey: input.idempotencyKey,
      });
    } else {
      if (!input.homeLocationId || !input.fromLocationId || !input.quantity)
        throw new DomainError("Choose the stock pool, source location and quantity.");
      await moveBulk(tx, actor, {
        type: "relocate",
        productId: input.productId,
        homeLocationId: input.homeLocationId,
        quantity: input.quantity,
        from: { state: "stored", locationId: input.fromLocationId },
        to: { state: "stored", locationId: input.toLocationId },
        reason: input.reason,
        idempotencyKey: input.idempotencyKey,
      });
    }
    return { duplicate: false };
  }, sql);
}
