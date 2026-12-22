import type { Permission } from "@/server/permissions";
import type { IconName } from "./Icon";

export interface NavItem {
  href: string;
  label: string;
  icon: IconName;
  /** Shorter label for the dock. */
  short?: string;
  /** One of the main places, shown in the dock on a computer. Everything else is under "Show all". */
  dock?: boolean;
  /** Hidden from people without this permission (the page itself still checks on the server). */
  perm?: Permission;
}

export interface NavGroup {
  title: string;
  items: NavItem[];
}

/** Every main screen, once. The dock on a computer and the Menu page both read this list. */
export const NAV_GROUPS: NavGroup[] = [
  {
    title: "Day to day",
    items: [
      { href: "/", label: "Home", icon: "home", dock: true },
      { href: "/events", label: "Events", icon: "calendar", dock: true },
      { href: "/operations", label: "Pick & return", icon: "pick", dock: true },
      { href: "/scan", label: "Scan", icon: "scan" },
    ],
  },
  {
    title: "Equipment",
    items: [
      { href: "/inventory", label: "Inventory", icon: "box", dock: true },
      { href: "/kits", label: "Kits & Templates", icon: "case", dock: true, short: "Kits" },
      { href: "/locations", label: "Locations", icon: "pin", dock: true },
      { href: "/transfers", label: "Transfers", icon: "van" },
      { href: "/stocktakes", label: "Stocktakes", icon: "count" },
      { href: "/labels", label: "Labels", icon: "tag" },
      { href: "/issues", label: "Issues & Maintenance", icon: "warning" },
    ],
  },
  {
    title: "Manage",
    items: [
      { href: "/reports", label: "Reports", icon: "chart", perm: "reports.view" },
      { href: "/data", label: "Import & export", icon: "transfer-file" },
      { href: "/settings", label: "Settings", icon: "cog", perm: "users.manage" },
      { href: "/help", label: "Help", icon: "help" },
    ],
  },
];

/** Phone bottom bar. "Menu" leads to every other screen. */
export const TABS: NavItem[] = [
  { href: "/", label: "Home", icon: "home" },
  { href: "/events", label: "Events", icon: "calendar" },
  { href: "/scan", label: "Scan", icon: "scan" },
  { href: "/inventory", label: "Inventory", icon: "box" },
  { href: "/menu", label: "Menu", icon: "grid" },
];

/** The groups with only the items this person may open. */
export function visibleGroups(allowed: (perm: Permission) => boolean): NavGroup[] {
  return NAV_GROUPS.map((g) => ({ ...g, items: g.items.filter((i) => !i.perm || allowed(i.perm)) })).filter((g) => g.items.length);
}

/** Which bottom tab is lit: screens without a tab of their own belong to Menu. */
export function activeTab(path: string): string {
  if (path === "/") return "/";
  const own = TABS.find((t) => t.href !== "/" && (path === t.href || path.startsWith(t.href + "/")));
  return own?.href ?? "/menu";
}

export function isCurrent(href: string, path: string): boolean {
  return href === "/" ? path === "/" : path === href || path.startsWith(href + "/");
}
