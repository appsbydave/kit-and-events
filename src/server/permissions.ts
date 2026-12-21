/**
 * Role → permission matrix. Enforced on the server in every action/route via
 * `requirePermission`. UI hiding is a convenience only.
 * Site-scoped grants (user_roles.site_id) restrict a role to one site.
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

/** True if any grant gives `perm`, either org-wide or for `siteId`. */
export function hasPermission(grants: RoleGrant[], perm: Permission, siteId?: string | null): boolean {
  return grants.some(
    (g) => ROLE_PERMISSIONS[g.role].has(perm) && (g.siteId === null || siteId === undefined || g.siteId === siteId),
  );
}

export const ROLE_LABELS: Record<Role, string> = {
  admin: "Administrator",
  event_manager: "Event manager",
  storekeeper: "Kit coordinator / storekeeper",
  volunteer: "Volunteer",
  read_only: "Read-only",
};
