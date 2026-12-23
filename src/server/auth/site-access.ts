/**
 * Which site an action touches, for roles limited to one site.
 *
 * A limited role can look at everything but only change things at its own site:
 * - an event belongs to the site it's held at and the site its equipment comes from;
 * - stock, stocktakes, problems and transfers belong to the site of their location.
 *
 * Sites are looked up from the record being changed, never taken from the form.
 */
import { sql as rootSql } from "@/server/db";
import { DomainError } from "@/server/errors";
import { hasPermission, type Permission } from "@/server/permissions";
import { requirePermission, type CurrentUser } from "./session";

export type SiteTarget =
  | { event: unknown }
  | { allocation: unknown }
  | { location: unknown }
  | { asset: unknown }
  | { stocktake: unknown }
  | { stocktakeLine: unknown }
  | { issue: unknown }
  | { transferFrom: unknown }
  | { transferTo: unknown }
  /** Sites chosen on a form for something that doesn't exist yet. */
  | { sites: (string | null)[] };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The sites a record belongs to; empty when it has none or doesn't exist. */
export async function sitesOf(organisationId: string, target: SiteTarget, sql = rootSql): Promise<string[]> {
  if ("sites" in target) return target.sites.filter((s) => s !== null);
  const [kind, raw] = Object.entries(target)[0] as [string, unknown];
  const id = String(raw ?? "");
  if (!UUID.test(id)) return [];
  const org = organisationId;
  const rows =
    kind === "event" ? await sql`SELECT ARRAY[site_id, venue_site_id] AS s FROM events WHERE id = ${id} AND organisation_id = ${org}`
    : kind === "allocation" ? await sql`SELECT ARRAY[e.site_id, e.venue_site_id] AS s FROM allocations a JOIN events e ON e.id = a.event_id WHERE a.id = ${id} AND a.organisation_id = ${org}`
    : kind === "location" ? await sql`SELECT ARRAY[site_id] AS s FROM locations WHERE id = ${id} AND organisation_id = ${org}`
    : kind === "asset" ? await sql`SELECT ARRAY[l.site_id] AS s FROM assets a JOIN locations l ON l.id = coalesce(a.current_location_id, a.home_location_id) WHERE a.id = ${id} AND a.organisation_id = ${org}`
    : kind === "stocktake" ? await sql`SELECT ARRAY[l.site_id] AS s FROM stocktakes t JOIN locations l ON l.id = t.location_id WHERE t.id = ${id} AND t.organisation_id = ${org}`
    : kind === "stocktakeLine" ? await sql`SELECT ARRAY[l.site_id] AS s FROM stocktake_lines n JOIN stocktakes t ON t.id = n.stocktake_id JOIN locations l ON l.id = t.location_id WHERE n.id = ${id} AND t.organisation_id = ${org}`
    : kind === "issue" ? await sql`SELECT ARRAY[l.site_id] AS s FROM issues i JOIN locations l ON l.id = coalesce(i.stock_location_id, i.home_location_id) WHERE i.id = ${id} AND i.organisation_id = ${org}`
    : kind === "transferFrom" ? await sql`SELECT ARRAY[l.site_id] AS s FROM transfers t JOIN locations l ON l.id = t.from_location_id WHERE t.id = ${id} AND t.organisation_id = ${org}`
    : await sql`SELECT ARRAY[l.site_id] AS s FROM transfers t JOIN locations l ON l.id = t.to_location_id WHERE t.id = ${id} AND t.organisation_id = ${org}`;
  return ((rows[0]?.s ?? []) as (string | null)[]).filter((s) => s !== null);
}

/** Refuse unless the person may do this at every target. Roles that cover all sites skip the look-ups. */
export async function assertSiteAccess(user: Pick<CurrentUser, "organisationId" | "grants">, perm: Permission, targets: SiteTarget[], sql = rootSql) {
  if (hasPermission(user.grants, perm, null)) return;
  for (const t of targets)
    if (!hasPermission(user.grants, perm, await sitesOf(user.organisationId, t, sql)))
      throw new DomainError("Your role only covers your own site, so you can look at this but not change it.", "forbidden");
}

/** `requirePermission`, and for a role limited to one site, that everything touched is at that site. */
export async function requireSitePermission(perm: Permission, ...targets: SiteTarget[]): Promise<CurrentUser> {
  const u = await requirePermission(perm);
  await assertSiteAccess(u, perm, targets);
  return u;
}
