/**
 * Role → permission matrix. Enforced on the server in every action/route via
 * `requirePermission`. UI hiding is a convenience only.
 * Site-scoped grants (user_roles.site_id) restrict a role to one site: see
 * `auth/site-access.ts` for how an action's site is worked out.
 */
export type Role = "admin" | "event_manager" | "storekeeper" | "volunteer" | "read_only";

export const PERMISSIONS = [
  "settings.manage",
  "users.manage",
  "locations.view",
  "locations.manage",
  "catalogue.view",
  "catalogue.manage",
  "catalogue.view_financial",
  "stock.intake",
  "stock.adjust", // corrections, write-off, home-location change
  "stock.relocate",
  "kits.manage",
  "events.view",
  "events.manage", // create/edit/duplicate/confirm/cancel
  "reservations.manage",
  "reservations.override_shortage",
  "ops.pick",
  "ops.dispatch",
  "ops.return",
  "ops.putaway",
  "issues.report",
  "issues.manage",
  "stocktake.count",
  "stocktake.reconcile",
  "transfers.manage",
  "reports.view",
  "data.import",
  "data.export",
  "audit.view",
  "events.close_with_exception",
] as const;
export type Permission = (typeof PERMISSIONS)[number];

const VIEW: Permission[] = ["locations.view", "catalogue.view", "events.view"];

export const ROLE_PERMISSIONS: Record<Role, ReadonlySet<Permission>> = {
  admin: new Set(PERMISSIONS),
  event_manager: new Set<Permission>([
    ...VIEW,
    "events.manage",
    "reservations.manage",
    "reservations.override_shortage",
    "kits.manage",
    "ops.pick",
    "issues.report",
    "reports.view",
    "data.export",
    "events.close_with_exception",
  ]),
  storekeeper: new Set<Permission>([
    ...VIEW,
    "stock.relocate",
    "ops.pick",
    "ops.dispatch",
    "ops.return",
    "ops.putaway",
    "issues.report",
    "issues.manage",
    "stocktake.count",
    "transfers.manage",
    "reports.view",
  ]),
  volunteer: new Set<Permission>([...VIEW, "ops.pick", "ops.return", "ops.putaway", "issues.report", "stocktake.count"]),
  read_only: new Set<Permission>(VIEW),
};

export interface RoleGrant {
  role: Role;
  siteId: string | null;
}

/** Shared by every site, so a role limited to one site never gives these. */
const ALL_SITES_ONLY: ReadonlySet<Permission> = new Set(["settings.manage", "users.manage", "data.import", "catalogue.manage"]);

/** Where something is: one site, several (any of them will do), or none (null or empty). */
export type SiteScope = string | null | readonly (string | null)[];

/**
 * True if any grant gives `perm` at `site`. Leave `site` out only to ask
 * "anywhere at all?", for example to decide whether to show a menu entry.
 */
export function hasPermission(grants: RoleGrant[], perm: Permission, site?: SiteScope): boolean {
  return grants.some((g) => {
    if (!ROLE_PERMISSIONS[g.role].has(perm)) return false;
    if (g.siteId === null) return true;
    if (ALL_SITES_ONLY.has(perm)) return false;
    return site === undefined || (typeof site === "string" ? site === g.siteId : !!site?.includes(g.siteId));
  });
}

/** The only sites where these grants give `perm`, or null when it covers every site. */
export function limitedSites(grants: RoleGrant[], perm: Permission): string[] | null {
  const mine = grants.filter((g) => ROLE_PERMISSIONS[g.role].has(perm));
  return mine.some((g) => g.siteId === null) ? null : mine.map((g) => g.siteId!);
}

export const ROLE_LABELS: Record<Role, string> = {
  admin: "Administrator",
  event_manager: "Event manager",
  storekeeper: "Kit coordinator / storekeeper",
  volunteer: "Volunteer",
  read_only: "Read-only",
};
