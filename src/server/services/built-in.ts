/**
 * Built-in kit: stock installed where it is kept (ceiling speakers, projectors,
 * amp racks). It is marked once per venue, then counts as already in place for
 * every event held there. It is never reserved, picked, sent out or returned,
 * and is never offered to events elsewhere. See D-029.
 */
import { sql as rootSql } from "@/server/db";
import { DomainError } from "@/server/errors";
import { inTransaction, type Actor, type Tx } from "./inventory";
import { audit } from "./reservations";

type Q = Tx | typeof rootSql;

export interface SiteStockRow {
  productId: string;
  productName: string;
  locationId: string;
  place: string;
  quantity: number;
  unit: string;
  builtIn: boolean;
}

/** Everything kept at a site, in walking order, with whether it is marked as built in. */
export async function siteStock(q: Q, actor: Actor, siteId: string): Promise<SiteStockRow[]> {
  const rows = await q<{ product_id: string; name: string; unit: string; location_id: string; place: string; qty: number; built_in: boolean }[]>`
    WITH u AS (
      SELECT product_id, home_location_id, quantity AS qty FROM stock_balances WHERE organisation_id = ${actor.organisationId} AND quantity > 0
      UNION ALL SELECT product_id, home_location_id, 1 FROM assets WHERE organisation_id = ${actor.organisationId} AND retired_at IS NULL)
    SELECT p.id AS product_id, p.name, p.unit, l.id AS location_id, location_breadcrumb(l.id) AS place, sum(u.qty) AS qty,
           EXISTS (SELECT 1 FROM built_in_stock b WHERE b.product_id = p.id AND b.location_id = l.id) AS built_in
    FROM u JOIN products p ON p.id = u.product_id JOIN locations l ON l.id = u.home_location_id
    WHERE l.site_id = ${siteId} AND l.organisation_id = ${actor.organisationId}
    GROUP BY p.id, p.name, p.unit, l.id ORDER BY location_route_key(l.id), lower(p.name)`;
  return rows.map((r) => ({
    productId: r.product_id, productName: r.name, unit: r.unit, locationId: r.location_id, place: r.place, quantity: Number(r.qty), builtIn: r.built_in,
  }));
}

/** Replace what is marked as built in at one site with exactly `items`. */
export async function setSiteBuiltIn(actor: Actor, siteId: string, items: { productId: string; locationId: string }[], sql = rootSql) {
  return inTransaction(async (tx) => {
    const [site] = await tx`SELECT name FROM locations WHERE id = ${siteId} AND organisation_id = ${actor.organisationId} AND type = 'site' FOR UPDATE`;
    if (!site) throw new DomainError("Venue not found.", "not_found");
    const key = (p: string, l: string) => `${p}:${l}`;
    const stock = await siteStock(tx, actor, siteId);
    const known = new Set(stock.map((s) => key(s.productId, s.locationId)));
    const wanted = new Set(items.map((i) => key(i.productId, i.locationId)));
    for (const w of wanted) if (!known.has(w)) throw new DomainError("Some of that kit is no longer kept at this venue. Reload and try again.", "stale");
    const add = stock.filter((s) => !s.builtIn && wanted.has(key(s.productId, s.locationId)));
    const remove = stock.filter((s) => s.builtIn && !wanted.has(key(s.productId, s.locationId)));
    for (const s of add)
      await tx`INSERT INTO built_in_stock (product_id, location_id, created_by) VALUES (${s.productId}, ${s.locationId}, ${actor.id}) ON CONFLICT DO NOTHING`;
    for (const s of remove) await tx`DELETE FROM built_in_stock WHERE product_id = ${s.productId} AND location_id = ${s.locationId}`;
    if (add.length || remove.length)
      await audit(tx, actor, "location", siteId, "built_in.update",
        `Built-in kit at ${site.name}: ${add.length} marked, ${remove.length} unmarked`,
        { marked: add.map((s) => s.productName), unmarked: remove.map((s) => s.productName) });
    return { added: add.length, removed: remove.length, total: wanted.size };
  }, sql);
}

export async function siteHasBuiltIn(q: Q, actor: Actor, siteId: string) {
  const [r] = await q`SELECT 1 FROM built_in_stock b JOIN locations l ON l.id = b.location_id
                      WHERE l.site_id = ${siteId} AND l.organisation_id = ${actor.organisationId} LIMIT 1`;
  return !!r;
}

export interface EventBuiltIn {
  productId: string;
  name: string;
  unit: string;
  quantity: number;
  unavailable: number;
}

/** What is already in place at an event's venue. Empty when no venue is set. */
export async function eventBuiltIn(q: Q, actor: Actor, eventId: string): Promise<EventBuiltIn[]> {
  const rows = await q<{ product_id: string; name: string; unit: string; quantity: number; unavailable: number }[]>`
    SELECT b.product_id, p.name, p.unit, b.quantity, b.unavailable
    FROM event_built_in b JOIN products p ON p.id = b.product_id
    WHERE b.event_id = ${eventId} AND p.organisation_id = ${actor.organisationId} AND b.quantity + b.unavailable > 0
    ORDER BY lower(p.name)`;
  return rows.map((r) => ({ productId: r.product_id, name: r.name, unit: r.unit, quantity: Number(r.quantity), unavailable: Number(r.unavailable) }));
}
