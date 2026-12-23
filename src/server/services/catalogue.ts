import { z } from "zod";
import { sql as rootSql } from "@/server/db";
import { DomainError } from "@/server/errors";
import { inTransaction, type Actor } from "./inventory";
import { audit } from "./reservations";

export const productSchema = z.object({
  name: z.string().trim().min(1, "Enter a name"),
  code: z.string().trim().min(1, "Enter an inventory code").max(40),
  trackingType: z.enum(["serialised", "bulk", "consumable"]),
  categoryId: z.string().uuid().nullable(),
  unit: z.string().trim().min(1).default("each"),
  allowsDecimal: z.boolean().default(false),
  barcode: z.string().trim().nullable(),
  description: z.string().nullable(),
  manufacturer: z.string().nullable(),
  model: z.string().nullable(),
  specifications: z.string().nullable(),
  handlingInstructions: z.string().nullable(),
  minStock: z.number().min(0).nullable(),
  replacementValue: z.number().min(0).nullable(),
  maintenanceIntervalDays: z.number().int().positive().nullable(),
  tags: z.array(z.string().trim().min(1)).default([]),
  notes: z.string().nullable(),
});
export type ProductInput = z.infer<typeof productSchema>;

export async function createProduct(actor: Actor, raw: unknown, sql = rootSql) {
  const v = productSchema.parse(raw);
  if (v.trackingType === "serialised" && v.allowsDecimal) throw new DomainError("Individually tracked items are counted in whole units.");
  return inTransaction(async (tx) => {
    const [p] = await tx<{ id: string }[]>`
      INSERT INTO products (organisation_id, category_id, name, code, barcode, tracking_type, unit, allows_decimal, description,
        manufacturer, model, specifications, handling_instructions, min_stock, replacement_value, maintenance_interval_days, tags, notes)
      VALUES (${actor.organisationId}, ${v.categoryId}, ${v.name}, ${v.code}, ${v.barcode}, ${v.trackingType}, ${v.unit}, ${v.allowsDecimal},
        ${v.description}, ${v.manufacturer}, ${v.model}, ${v.specifications}, ${v.handlingInstructions}, ${v.minStock},
        ${v.replacementValue}, ${v.maintenanceIntervalDays}, ${v.tags}, ${v.notes})
      RETURNING id`;
    await audit(tx, actor, "product", p.id, "create", `Created ${v.name} (${v.code})`);
    return p.id;
  }, sql);
}

/** Edit descriptive fields. Tracking type cannot change once stock exists. Quantities are never edited here. */
export async function updateProduct(actor: Actor, id: string, expectedVersion: number, raw: unknown, sql = rootSql) {
  const v = productSchema.parse(raw);
  return inTransaction(async (tx) => {
    const [cur] = await tx`SELECT * FROM products WHERE id = ${id} AND organisation_id = ${actor.organisationId} FOR UPDATE`;
    if (!cur) throw new DomainError("Equipment not found.", "not_found");
    if (cur.version !== expectedVersion) throw new DomainError("Someone else changed this record. Reload to see their changes.", "stale");
    if (cur.tracking_type !== v.trackingType) {
      const [{ n }] = await tx`SELECT (SELECT count(*) FROM inventory_movements WHERE product_id = ${id})::int AS n`;
      if (n > 0) throw new DomainError("Tracking type can't change once stock has been recorded.", "conflict");
    }
    await tx`UPDATE products SET category_id = ${v.categoryId}, name = ${v.name}, code = ${v.code}, barcode = ${v.barcode},
      tracking_type = ${v.trackingType}, unit = ${v.unit}, allows_decimal = ${v.allowsDecimal}, description = ${v.description},
      manufacturer = ${v.manufacturer}, model = ${v.model}, specifications = ${v.specifications},
      handling_instructions = ${v.handlingInstructions}, min_stock = ${v.minStock}, replacement_value = ${v.replacementValue},
      maintenance_interval_days = ${v.maintenanceIntervalDays}, tags = ${v.tags}, notes = ${v.notes},
      version = version + 1, updated_at = now()
      WHERE id = ${id}`;
    await audit(tx, actor, "product", id, "update", `Updated ${v.name}`);
  }, sql);
}

export async function createCategory(actor: Actor, input: { name: string; parentId: string | null }, sql = rootSql) {
  if (!input.name?.trim()) throw new DomainError("Enter a category name.");
  const [c] = await sql<{ id: string }[]>`
    INSERT INTO categories (organisation_id, parent_id, name) VALUES (${actor.organisationId}, ${input.parentId}, ${input.name.trim()})
    RETURNING id`;
  return c.id;
}

export async function listCategories(actor: Actor, sql = rootSql) {
  return sql<{ id: string; name: string; parent_id: string | null; label: string }[]>`
    SELECT c.id, c.name, c.parent_id, coalesce(p.name || ' › ', '') || c.name AS label
    FROM categories c LEFT JOIN categories p ON p.id = c.parent_id
    WHERE c.organisation_id = ${actor.organisationId} AND NOT c.is_archived
    ORDER BY coalesce(p.sort_order, c.sort_order), coalesce(p.name, c.name), c.parent_id NULLS FIRST, c.name`;
}

export interface InventoryRow {
  id: string;
  name: string;
  code: string;
  tracking_type: "serialised" | "bulk" | "consumable";
  unit: string;
  category: string | null;
  owned: number;
  in_store: number;
  out: number;
  unavailable: number;
  awaiting: number;
  misplaced: number;
  min_stock: number | null;
  sites: string | null;
  /** Where most of it is kept (within the chosen site, if one is chosen), and how many places it is kept in altogether. */
  place: string | null;
  place_route: string | null;
  places: number;
}

/**
 * One row per product with clearly separated quantities (never summed together):
 * owned (not retired), in_store (serviceable, stored anywhere), out (picked/dispatched/in transit),
 * awaiting (returned, awaiting inspection/put-away), unavailable (quarantined/missing).
 */
export async function inventoryList(
  actor: Actor,
  f: { q?: string; categoryId?: string; siteId?: string; tracking?: string; status?: string; archived?: boolean },
  sql = rootSql,
) {
  const q = f.q ? `%${f.q.toLowerCase()}%` : null;
  return sql<InventoryRow[]>`
    WITH units AS (
      SELECT product_id, state, 1::numeric AS qty, home_location_id, current_location_id FROM assets
        WHERE organisation_id = ${actor.organisationId} AND retired_at IS NULL
      UNION ALL
      SELECT product_id, state, quantity, home_location_id, current_location_id FROM stock_balances
        WHERE organisation_id = ${actor.organisationId}
    ), agg AS (
      SELECT u.product_id,
        sum(qty) AS owned,
        sum(qty) FILTER (WHERE state = 'stored') AS in_store,
        sum(qty) FILTER (WHERE state IN ('picked','dispatched','in_transit')) AS out,
        sum(qty) FILTER (WHERE state IN ('awaiting_inspection','awaiting_putaway')) AS awaiting,
        sum(qty) FILTER (WHERE state IN ('quarantined','missing')) AS unavailable,
        sum(qty) FILTER (WHERE state = 'stored' AND current_location_id <> home_location_id) AS misplaced,
        string_agg(DISTINCT s.name, ', ') AS sites,
        bool_or(${f.siteId ?? null}::uuid IS NULL OR h.site_id = ${f.siteId ?? null}::uuid) AS site_match
      FROM units u JOIN locations h ON h.id = u.home_location_id JOIN locations s ON s.id = h.site_id
      GROUP BY u.product_id
    ), main_home AS (
      SELECT DISTINCT ON (h.product_id) h.product_id, h.home_location_id, count(*) OVER (PARTITION BY h.product_id) AS places
      FROM (SELECT product_id, home_location_id, sum(qty) AS qty FROM units GROUP BY 1, 2 HAVING sum(qty) > 0) h
      JOIN locations l ON l.id = h.home_location_id
      ORDER BY h.product_id, (l.site_id IS NOT DISTINCT FROM ${f.siteId ?? null}::uuid) DESC, h.qty DESC, l.name
    )
    SELECT p.id, p.name, p.code, p.tracking_type, p.unit, c.name AS category, p.min_stock,
      coalesce(a.owned,0) AS owned, coalesce(a.in_store,0) AS in_store, coalesce(a.out,0) AS out,
      coalesce(a.awaiting,0) AS awaiting, coalesce(a.unavailable,0) AS unavailable, coalesce(a.misplaced,0) AS misplaced, a.sites,
      location_breadcrumb(m.home_location_id) AS place, location_route_key(m.home_location_id) AS place_route, coalesce(m.places, 0)::int AS places
    FROM products p
    LEFT JOIN categories c ON c.id = p.category_id
    LEFT JOIN agg a ON a.product_id = p.id
    LEFT JOIN main_home m ON m.product_id = p.id
    WHERE p.organisation_id = ${actor.organisationId}
      AND p.is_archived = ${f.archived ?? false}
      AND (${q}::text IS NULL OR lower(p.name) LIKE ${q} OR lower(p.code) LIKE ${q} OR lower(coalesce(p.barcode,'')) LIKE ${q}
           OR lower(coalesce(p.manufacturer,'') || ' ' || coalesce(p.model,'')) LIKE ${q}
           OR EXISTS (SELECT 1 FROM assets x WHERE x.product_id = p.id AND (lower(x.asset_code) LIKE ${q} OR lower(coalesce(x.serial_number,'')) LIKE ${q} OR lower(coalesce(x.barcode,'')) LIKE ${q})))
      AND (${f.categoryId ?? null}::uuid IS NULL OR p.category_id = ${f.categoryId ?? null}::uuid OR c.parent_id = ${f.categoryId ?? null}::uuid)
      AND (${f.tracking ?? null}::text IS NULL OR p.tracking_type::text = ${f.tracking ?? null})
      AND (${f.siteId ?? null}::uuid IS NULL OR coalesce(a.site_match, false))
      AND (${f.status ?? null}::text IS NULL
           OR (${f.status ?? null} = 'unavailable' AND coalesce(a.unavailable,0) > 0)
           OR (${f.status ?? null} = 'out' AND coalesce(a.out,0) > 0)
           OR (${f.status ?? null} = 'awaiting' AND coalesce(a.awaiting,0) > 0)
           OR (${f.status ?? null} = 'misplaced' AND coalesce(a.misplaced,0) > 0)
           OR (${f.status ?? null} = 'low' AND p.min_stock IS NOT NULL AND coalesce(a.in_store,0) < p.min_stock))
    ORDER BY p.name
    LIMIT 500`;
}
