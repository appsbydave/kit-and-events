/**
 * Availability & reservation engine.
 *
 * Capacity model
 *  - Stock is grouped into POOLS: (product, home location). Serialised assets
 *    belong to the pool of their home location.
 *  - Forecast capacity of a pool = everything owned in it that is NOT
 *    quarantined, missing or retired. Items out at another event are counted,
 *    because their own allocation already occupies the overlapping time.
 *  - Demand = non-released allocations whose period overlaps (half-open).
 *  - For bulk pools we take the PEAK overlapping demand inside the proposed
 *    period (bookings that don't overlap each other are not summed).
 *  - Serialised assets are protected by a GiST exclusion constraint.
 *  - Bulk reservations lock the product row (SELECT … FOR UPDATE) so two
 *    users can never both take the last unit.
 */
import { sql as rootSql } from "@/server/db";
import { DomainError } from "@/server/errors";
import { freeQuantity, round3, type Interval } from "./availability-core";
import { inTransaction, type Actor, type Tx } from "./inventory";

type Q = Tx | typeof rootSql;

export interface Period {
  start: Date;
  end: Date;
}

export interface PoolAvailability {
  poolLocationId: string;
  poolLocationName: string;
  siteId: string;
  siteName: string;
  capacity: number; // forecast-eligible units owned in the pool
  readyNow: number; // physically stored in place & serviceable right now
  booked: number; // peak overlapping demand from other allocations
  free: number;
  atRisk: number; // capacity that is currently out/overdue/awaiting put-away
  builtIn: boolean; // installed there: never reserved or collected for an event
}

/** Parse a Postgres tstzrange returned as text "[a,b)". */
export function parseRange(r: string): Period {
  const m = /^[[(]"?([^",]+)"?,"?([^")]+)"?[\])]$/.exec(r);
  if (!m) throw new Error(`Bad range ${r}`);
  return { start: new Date(m[1]), end: new Date(m[2]) };
}

export async function poolAvailability(
  q: Q,
  actor: Actor,
  productId: string,
  period: Period,
  opts: { excludeEventId?: string } = {},
): Promise<PoolAvailability[]> {
  const [p] = await q<{ tracking_type: string }[]>`
    SELECT tracking_type FROM products WHERE id = ${productId} AND organisation_id = ${actor.organisationId}`;
  if (!p) throw new DomainError("Product not found.", "not_found");

  const pools =
    p.tracking_type === "serialised"
      ? await q<{ pool: string; capacity: number; ready: number; at_risk: number }[]>`
          SELECT home_location_id AS pool,
                 count(*) FILTER (WHERE state NOT IN ('quarantined','missing'))::numeric AS capacity,
                 count(*) FILTER (WHERE state = 'stored' AND current_location_id = home_location_id AND condition = 'good')::numeric AS ready,
                 count(*) FILTER (WHERE state IN ('dispatched','in_transit','awaiting_inspection','awaiting_putaway','picked')
                                  OR (state = 'stored' AND current_location_id <> home_location_id))::numeric AS at_risk
          FROM assets WHERE product_id = ${productId} AND retired_at IS NULL
          GROUP BY home_location_id`
      : await q<{ pool: string; capacity: number; ready: number; at_risk: number }[]>`
          SELECT home_location_id AS pool,
                 coalesce(sum(quantity) FILTER (WHERE state NOT IN ('quarantined','missing')),0) AS capacity,
                 coalesce(sum(quantity) FILTER (WHERE state = 'stored' AND current_location_id = home_location_id),0) AS ready,
                 coalesce(sum(quantity) FILTER (WHERE state IN ('dispatched','in_transit','awaiting_inspection','awaiting_putaway','picked')
                                  OR (state = 'stored' AND current_location_id <> home_location_id)),0) AS at_risk
          FROM stock_balances WHERE product_id = ${productId}
          GROUP BY home_location_id`;

  if (pools.length === 0) return [];

  const allocs = await q<{ pool_location_id: string; quantity: number; period: string; qty_returned: number; qty_consumed: number; qty_missing: number; qty_dispatched: number }[]>`
    SELECT pool_location_id, quantity, period::text AS period, qty_returned, qty_consumed, qty_missing, qty_dispatched
    FROM allocations
    WHERE product_id = ${productId} AND status <> 'released'
      AND period && tstzrange(${period.start}, ${period.end}, '[)')
      AND (${opts.excludeEventId ?? null}::uuid IS NULL OR event_id <> ${opts.excludeEventId ?? null}::uuid)`;

  const locs = await q<{ id: string; name: string; site_id: string; site_name: string; crumb: string; built_in: boolean }[]>`
    SELECT l.id, l.name, l.site_id, s.name AS site_name, location_breadcrumb(l.id) AS crumb,
           EXISTS (SELECT 1 FROM built_in_stock b WHERE b.product_id = ${productId} AND b.location_id = l.id) AS built_in
    FROM locations l JOIN locations s ON s.id = l.site_id
    WHERE l.id = ANY(${pools.map((x) => x.pool)}::uuid[])`;
  const locMap = new Map(locs.map((l) => [l.id, l]));

  return pools
    .map((pool) => {
      const bookings: Interval[] = allocs
        .filter((a) => a.pool_location_id === pool.pool)
        .map((a) => ({ ...parseRange(a.period), quantity: Number(a.quantity) }));
      const l = locMap.get(pool.pool)!;
      return {
        poolLocationId: pool.pool,
        poolLocationName: l?.crumb ?? l?.name ?? "Unknown",
        siteId: l?.site_id,
        siteName: l?.site_name,
        capacity: round3(Number(pool.capacity)),
        readyNow: round3(Number(pool.ready)),
        booked: round3(Number(pool.capacity) - freeQuantity(Number(pool.capacity), bookings, period)),
        free: freeQuantity(Number(pool.capacity), bookings, period),
        atRisk: round3(Number(pool.at_risk)),
        builtIn: !!l?.built_in,
      };
    })
    .sort((a, b) => a.poolLocationName.localeCompare(b.poolLocationName));
}

async function eventForUpdate(tx: Tx, actor: Actor, eventId: string) {
  const [e] = await tx<{ id: string; status: string; period: string; site_id: string | null }[]>`
    SELECT id, status, period::text AS period, site_id FROM events
    WHERE id = ${eventId} AND organisation_id = ${actor.organisationId} FOR UPDATE`;
  if (!e) throw new DomainError("Event not found.", "not_found");
  if (["closed", "cancelled"].includes(e.status))
    throw new DomainError("This event is closed or cancelled; reservations cannot change.", "conflict");
  return { ...e, periodRange: parseRange(e.period) };
}

/**
 * Reserve `quantity` units from a bulk/consumable pool for an event.
 * Locks the product row so concurrent reservations serialise.
 */
export async function reserveBulk(
  actor: Actor,
  input: { eventId: string; productId: string; poolLocationId: string; quantity: number; status?: "provisional" | "confirmed" },
  sql = rootSql,
) {
  if (!(input.quantity > 0)) throw new DomainError("Quantity must be greater than zero.");
  return inTransaction(async (tx) => {
    const ev = await eventForUpdate(tx, actor, input.eventId);
    const [p] = await tx`SELECT tracking_type, name FROM products WHERE id = ${input.productId} AND organisation_id = ${actor.organisationId} FOR UPDATE`;
    if (!p) throw new DomainError("Product not found.", "not_found");
    if (p.tracking_type === "serialised") throw new DomainError("Reserve serialised equipment by asset.");
    const pools = await poolAvailability(tx, actor, input.productId, ev.periodRange);
    const pool = pools.find((x) => x.poolLocationId === input.poolLocationId);
    if (pool?.builtIn) throw new DomainError(`${p.name} is built in at ${pool.poolLocationName}, so it can't be reserved.`, "unavailable");
    const free = pool?.free ?? 0;
    // Fail closed: anything other than a finite free quantity blocks the reservation.
    if (!Number.isFinite(free) || !(input.quantity <= free))
      throw new DomainError(`Only ${free} available from that location for this event's period.`, "unavailable", { free });
    const [a] = await tx<{ id: string }[]>`
      INSERT INTO allocations (organisation_id, event_id, product_id, pool_location_id, quantity, status, period, created_by)
      VALUES (${actor.organisationId}, ${ev.id}, ${input.productId}, ${input.poolLocationId}, ${input.quantity},
              ${input.status ?? "confirmed"}, ${ev.period}::tstzrange, ${actor.id})
      RETURNING id`;
    await audit(tx, actor, "event", ev.id, "reserve", `Reserved ${input.quantity} × ${p.name} from ${pool?.poolLocationName}`);
    return a.id;
  }, sql);
}

/** Reserve one specific serialised asset. The exclusion constraint is the final guard. */
export async function reserveAsset(
  actor: Actor,
  input: { eventId: string; assetId: string; status?: "provisional" | "confirmed" },
  sql = rootSql,
) {
  return inTransaction(async (tx) => {
    const ev = await eventForUpdate(tx, actor, input.eventId);
    const [a] = await tx<{ id: string; product_id: string; home_location_id: string; state: string; retired_at: Date | null; asset_code: string }[]>`
      SELECT id, product_id, home_location_id, state, retired_at, asset_code FROM assets
      WHERE id = ${input.assetId} AND organisation_id = ${actor.organisationId}`;
    if (!a) throw new DomainError("Asset not found.", "not_found");
    if (a.retired_at) throw new DomainError(`${a.asset_code} has been retired.`, "unavailable");
    if (a.state === "quarantined" || a.state === "missing")
      throw new DomainError(`${a.asset_code} is ${a.state} and cannot be reserved.`, "unavailable");
    const [fixed] = await tx`SELECT 1 FROM built_in_stock WHERE product_id = ${a.product_id} AND location_id = ${a.home_location_id}`;
    if (fixed) throw new DomainError(`${a.asset_code} is built in where it is kept, so it can't be reserved.`, "unavailable");
    const [row] = await tx<{ id: string }[]>`
      INSERT INTO allocations (organisation_id, event_id, product_id, asset_id, pool_location_id, quantity, status, period, created_by)
      VALUES (${actor.organisationId}, ${ev.id}, ${a.product_id}, ${a.id}, ${a.home_location_id}, 1,
              ${input.status ?? "confirmed"}, ${ev.period}::tstzrange, ${actor.id})
      RETURNING id`;
    await audit(tx, actor, "event", ev.id, "reserve", `Reserved asset ${a.asset_code}`);
    return row.id;
  }, sql);
}

/** Release an allocation that has not been picked. */
export async function releaseAllocation(actor: Actor, allocationId: string, sql = rootSql) {
  return inTransaction(async (tx) => {
    const [a] = await tx`SELECT id, event_id, qty_picked, status FROM allocations
      WHERE id = ${allocationId} AND organisation_id = ${actor.organisationId} FOR UPDATE`;
    if (!a) throw new DomainError("Allocation not found.", "not_found");
    if (a.status === "released") return;
    if (Number(a.qty_picked) > 0)
      throw new DomainError("Items have already been picked; un-pick them before releasing.", "conflict");
    await tx`UPDATE allocations SET status = 'released', updated_at = now(), version = version + 1 WHERE id = ${allocationId}`;
    await audit(tx, actor, "event", a.event_id, "release", `Released allocation ${allocationId}`);
  }, sql);
}

export interface RequirementStatus {
  productId: string;
  productName: string;
  productCode: string;
  trackingType: "serialised" | "bulk" | "consumable";
  required: number;
  allocated: number;
  /** Already in place at the venue, up to the quantity required. Covers the need before anything is reserved. */
  builtIn: number;
  shortage: number;
  sources: { label: string; quantity: number }[];
}

/** Required vs allocated per product for an event (consolidated across kits). */
export async function requirementStatus(q: Q, actor: Actor, eventId: string): Promise<RequirementStatus[]> {
  const rows = await q<{
    product_id: string; name: string; code: string; tracking_type: RequirementStatus["trackingType"];
    required: number; allocated: number; built_in: number; sources: { label: string; quantity: number }[];
  }[]>`
    WITH req AS (
      SELECT product_id, sum(quantity) AS required,
             json_agg(json_build_object('label', coalesce(source_label, 'Added directly'), 'quantity', quantity) ORDER BY created_at) AS sources
      FROM event_requirements WHERE event_id = ${eventId} AND NOT is_optional GROUP BY product_id
    ), alloc AS (
      SELECT product_id, sum(quantity) AS allocated FROM allocations
      WHERE event_id = ${eventId} AND status <> 'released' GROUP BY product_id
    ), fixed AS (
      SELECT product_id, quantity FROM event_built_in WHERE event_id = ${eventId}
    )
    SELECT p.id AS product_id, p.name, p.code, p.tracking_type,
           coalesce(req.required, 0) AS required, coalesce(alloc.allocated, 0) AS allocated,
           least(coalesce(req.required, 0), coalesce(fixed.quantity, 0)) AS built_in,
           coalesce(req.sources, '[]'::json) AS sources
    FROM products p
    LEFT JOIN req ON req.product_id = p.id
    LEFT JOIN alloc ON alloc.product_id = p.id
    LEFT JOIN fixed ON fixed.product_id = p.id
    WHERE p.organisation_id = ${actor.organisationId} AND (req.product_id IS NOT NULL OR alloc.product_id IS NOT NULL)
    ORDER BY p.name`;
  return rows.map((r) => ({
    productId: r.product_id,
    productName: r.name,
    productCode: r.code,
    trackingType: r.tracking_type,
    required: round3(Number(r.required)),
    allocated: round3(Number(r.allocated)),
    builtIn: round3(Number(r.built_in)),
    shortage: round3(Math.max(0, Number(r.required) - Number(r.built_in) - Number(r.allocated))),
    sources: r.sources,
  }));
}

/**
 * Allocate outstanding requirements automatically from the event's preferred
 * site, then from stock kept at the venue itself. Stock at other sites is reported as alternatives and must be
 * reserved explicitly (spec §10 "require confirmation … from another site").
 * Never marks a shortfall as fulfilled.
 */
export async function autoAllocate(actor: Actor, eventId: string, sql = rootSql, onlyProducts?: string[]) {
  const status = (await requirementStatus(sql, actor, eventId)).filter((s) => !onlyProducts || onlyProducts.includes(s.productId));
  const [ev] = await sql<{ period: string; site_id: string | null; venue_site_id: string | null }[]>`
    SELECT period::text AS period, site_id, venue_site_id FROM events WHERE id = ${eventId} AND organisation_id = ${actor.organisationId}`;
  if (!ev) throw new DomainError("Event not found.", "not_found");
  const period = parseRange(ev.period);
  const results: { productId: string; allocated: number; shortage: number }[] = [];

  for (const line of status) {
    let need = line.shortage;
    let got = 0;
    if (need <= 0) continue;
    const pools = (await poolAvailability(sql, actor, line.productId, period, {}))
      .filter((p) => !p.builtIn && (!ev.site_id || p.siteId === ev.site_id || p.siteId === ev.venue_site_id))
      .sort((a, b) => Number(b.siteId === ev.site_id) - Number(a.siteId === ev.site_id) || b.free - a.free);
    if (line.trackingType === "serialised") {
      for (const pool of pools) {
        if (need <= 0) break;
        const free = await sql<{ id: string }[]>`
          SELECT a.id FROM assets a
          WHERE a.product_id = ${line.productId} AND a.home_location_id = ${pool.poolLocationId}
            AND a.retired_at IS NULL AND a.state NOT IN ('quarantined','missing')
            AND NOT EXISTS (SELECT 1 FROM allocations x WHERE x.asset_id = a.id AND x.status <> 'released'
                            AND x.period && tstzrange(${period.start}, ${period.end}, '[)'))
          ORDER BY a.asset_code`;
        for (const a of free) {
          if (need <= 0) break;
          try {
            await reserveAsset(actor, { eventId, assetId: a.id }, sql);
            need -= 1;
            got += 1;
          } catch (e) {
            if (e instanceof DomainError && e.code === "unavailable") continue; // lost a race; try next
            throw e;
          }
        }
      }
    } else {
      for (const pool of pools) {
        if (need <= 0) break;
        const take = Math.min(need, pool.free);
        if (take <= 0) continue;
        try {
          await reserveBulk(actor, { eventId, productId: line.productId, poolLocationId: pool.poolLocationId, quantity: take }, sql);
          need = round3(need - take);
          got = round3(got + take);
        } catch (e) {
          if (e instanceof DomainError && e.code === "unavailable") continue;
          throw e;
        }
      }
    }
    results.push({ productId: line.productId, allocated: got, shortage: need });
  }
  return results;
}

export async function audit(q: Q, actor: Actor, entityType: string, entityId: string | null, action: string, summary: string, changes?: unknown) {
  await q`INSERT INTO audit_log (organisation_id, user_id, entity_type, entity_id, action, summary, changes)
          VALUES (${actor.organisationId}, ${actor.id}, ${entityType}, ${entityId}, ${action}, ${summary}, ${changes ? q.json(changes as never) : null})`;
}
