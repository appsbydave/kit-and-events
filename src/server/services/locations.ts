import { z } from "zod";
import { sql as rootSql } from "@/server/db";
import { DomainError } from "@/server/errors";
import { inTransaction, type Actor } from "./inventory";
import { audit } from "./reservations";

export const LOCATION_TYPES = [
  "site", "building", "room", "cupboard", "shelf", "rack", "container", "vehicle", "area", "prep_area", "receiving_area", "quarantine", "other",
] as const;
export const LOCATION_TYPE_LABEL: Record<(typeof LOCATION_TYPES)[number], string> = {
  site: "Site", building: "Building", room: "Room", cupboard: "Cupboard", shelf: "Shelf", rack: "Rack",
  container: "Box / case", vehicle: "Vehicle", area: "Area", prep_area: "Preparation area",
  receiving_area: "Receiving area", quarantine: "Quarantine / repair", other: "Other",
};

export const locationSchema = z
  .object({
    name: z.string().trim().min(1, "Enter a name"),
    type: z.enum(LOCATION_TYPES),
    parentId: z.string().uuid().nullable(),
    code: z.string().trim().max(40).nullable(),
    description: z.string().nullable(),
    accessInstructions: z.string().nullable(),
    sortOrder: z.coerce.number().int().default(0),
  })
  .refine((v) => (v.type === "site") === (v.parentId === null), {
    message: "Sites are top-level; every other location needs a parent",
    path: ["parentId"],
  });

export interface LocationRow {
  id: string;
  parent_id: string | null;
  site_id: string;
  name: string;
  type: (typeof LOCATION_TYPES)[number];
  code: string | null;
  sort_order: number;
  depth: number;
  is_archived: boolean;
  crumb: string;
}

export async function listLocations(actor: Actor, opts: { includeArchived?: boolean } = {}, sql = rootSql) {
  return sql<LocationRow[]>`
    SELECT id, parent_id, site_id, name, type, code, sort_order, depth, is_archived, location_breadcrumb(id) AS crumb
    FROM locations WHERE organisation_id = ${actor.organisationId}
      AND (${opts.includeArchived ?? false} OR NOT is_archived)
    ORDER BY location_route_key(id)`;
}

export async function createLocation(actor: Actor, raw: unknown, sql = rootSql) {
  const v = locationSchema.parse(raw);
  return inTransaction(async (tx) => {
    const [l] = await tx<{ id: string }[]>`
      INSERT INTO locations (organisation_id, parent_id, name, type, code, description, access_instructions, sort_order)
      VALUES (${actor.organisationId}, ${v.parentId}, ${v.name}, ${v.type}, ${v.code}, ${v.description}, ${v.accessInstructions}, ${v.sortOrder})
      RETURNING id`;
    await audit(tx, actor, "location", l.id, "create", `Created location ${v.name}`);
    return l.id;
  }, sql);
}

export async function updateLocation(actor: Actor, id: string, raw: unknown, sql = rootSql) {
  const v = locationSchema.parse(raw);
  return inTransaction(async (tx) => {
    const [cur] = await tx`SELECT * FROM locations WHERE id = ${id} AND organisation_id = ${actor.organisationId} FOR UPDATE`;
    if (!cur) throw new DomainError("Location not found.", "not_found");
    await tx`UPDATE locations SET name = ${v.name}, type = ${v.type}, parent_id = ${v.parentId}, code = ${v.code},
             description = ${v.description}, access_instructions = ${v.accessInstructions}, sort_order = ${v.sortOrder}
             WHERE id = ${id}`;
    await audit(tx, actor, "location", id, "update", `Updated location ${v.name}`, { before: { name: cur.name, parent_id: cur.parent_id } });
  }, sql);
}

/** Archive only when nothing lives there (as home or current) and no active children remain. */
export async function archiveLocation(actor: Actor, id: string, sql = rootSql) {
  return inTransaction(async (tx) => {
    const [cur] = await tx`SELECT name FROM locations WHERE id = ${id} AND organisation_id = ${actor.organisationId} FOR UPDATE`;
    if (!cur) throw new DomainError("Location not found.", "not_found");
    const [c] = await tx<{ children: number; assets: number; stock: number }[]>`
      SELECT (SELECT count(*) FROM locations WHERE parent_id = ${id} AND NOT is_archived)::int AS children,
             (SELECT count(*) FROM assets WHERE retired_at IS NULL AND (home_location_id = ${id} OR current_location_id = ${id}))::int AS assets,
             (SELECT count(*) FROM stock_balances WHERE quantity > 0 AND (home_location_id = ${id} OR current_location_id = ${id}))::int AS stock`;
    if (c.children || c.assets || c.stock)
      throw new DomainError(
        `Can't archive: it still has ${c.children} active sub-location(s), ${c.assets} asset(s) and ${c.stock} stock line(s). Move them first.`,
        "conflict",
      );
    await tx`UPDATE locations SET is_archived = true, updated_at = now() WHERE id = ${id}`;
    await audit(tx, actor, "location", id, "archive", `Archived location ${cur.name}`);
  }, sql);
}

/** Everything whose home or current location is this location or any descendant. */
export async function locationContents(actor: Actor, id: string, sql = rootSql) {
  const assets = await sql<{
    id: string; asset_code: string; product_name: string; product_id: string; state: string; condition: string;
    home_crumb: string; current_crumb: string | null; is_home: boolean; misplaced: boolean;
  }[]>`
    SELECT a.id, a.asset_code, p.name AS product_name, p.id AS product_id, a.state, a.condition,
           location_breadcrumb(a.home_location_id) AS home_crumb,
           location_breadcrumb(a.current_location_id) AS current_crumb,
           (h.id = ${id} OR ${id} = ANY(h.path_ids)) AS is_home,
           (a.current_location_id IS NOT NULL AND a.current_location_id <> a.home_location_id) AS misplaced
    FROM assets a JOIN products p ON p.id = a.product_id
    JOIN locations h ON h.id = a.home_location_id
    LEFT JOIN locations c ON c.id = a.current_location_id
    WHERE a.organisation_id = ${actor.organisationId} AND a.retired_at IS NULL
      AND ((h.id = ${id} OR ${id} = ANY(h.path_ids)) OR (c.id = ${id} OR ${id} = ANY(c.path_ids)))
    ORDER BY location_route_key(a.home_location_id), p.name, a.asset_code`;
  const stock = await sql<{
    product_id: string; product_name: string; unit: string; state: string; quantity: number;
    home_crumb: string; current_crumb: string | null; event_name: string | null; misplaced: boolean;
  }[]>`
    SELECT b.product_id, p.name AS product_name, p.unit, b.state, b.quantity,
           location_breadcrumb(b.home_location_id) AS home_crumb,
           location_breadcrumb(b.current_location_id) AS current_crumb, e.name AS event_name,
           (b.current_location_id IS NOT NULL AND b.current_location_id <> b.home_location_id) AS misplaced
    FROM stock_balances b JOIN products p ON p.id = b.product_id
    JOIN locations h ON h.id = b.home_location_id
    LEFT JOIN locations c ON c.id = b.current_location_id
    LEFT JOIN events e ON e.id = b.custody_event_id
    WHERE b.organisation_id = ${actor.organisationId}
      AND ((h.id = ${id} OR ${id} = ANY(h.path_ids)) OR (c.id = ${id} OR ${id} = ANY(c.path_ids)))
    ORDER BY location_route_key(b.home_location_id), p.name, b.state`;
  return { assets, stock };
}
