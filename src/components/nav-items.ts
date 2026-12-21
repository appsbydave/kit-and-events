import type { Permission } from "@/server/permissions";

export interface NavItem {
  href: string;
  label: string;
  icon: string;
  /** One plain-English line, shown on the Menu page. */
  about?: string;
  /** Hidden from people without this permission (the page itself still checks on the server). */
  perm?: Permission;
}

export interface NavGroup {
  title: string;
  items: NavItem[];
}

/** Every main screen, once. The desktop sidebar and the phone Menu page both read this list. */
export const NAV_GROUPS: NavGroup[] = [
  {
    title: "Day to day",
    items: [
      { href: "/", label: "Dashboard", icon: "⌂", about: "What needs attention today" },
      { href: "/events", label: "Events", icon: "▦", about: "Plan events and their kit lists" },
      { href: "/operations", label: "Operations", icon: "⇄", about: "Pick, send out, return and put away" },
      { href: "/scan", label: "Scan", icon: "▣", about: "Look something up by its label" },
    ],
  },
  {
    title: "Equipment",
    items: [
      { href: "/inventory", label: "Inventory", icon: "▤", about: "Everything you own and where it is" },
      { href: "/kits", label: "Kits & Templates", icon: "◫", about: "Sets of kit you use again and again" },
      { href: "/locations", label: "Locations", icon: "⌖", about: "Sites, cupboards, shelves and the van" },
      { href: "/transfers", label: "Transfers", icon: "⇆", about: "Move kit between sites" },
      { href: "/stocktakes", label: "Stocktakes", icon: "☑", about: "Count what's really there" },
      { href: "/issues", label: "Issues & Maintenance", icon: "⚠", about: "Damaged, faulty or missing kit" },
    ],
  },
  {
    title: "Manage",
    items: [
      { href: "/reports", label: "Reports", icon: "≡", about: "Printable summaries", perm: "reports.view" },
      { href: "/data", label: "Import & export", icon: "⇅", about: "Spreadsheets in and out" },
      { href: "/settings", label: "Settings", icon: "⚙", about: "Users, branding and Planning Center", perm: "users.manage" },
      { href: "/help", label: "Help", icon: "?", about: "Quick-start guides" },
    ],
  },
];

/** Phone bottom bar. "Menu" leads to every other screen. */
export const TABS: NavItem[] = [
  { href: "/", label: "Home", icon: "⌂" },
  { href: "/events", label: "Events", icon: "▦" },
  { href: "/inventory", label: "Inventory", icon: "▤" },
  { href: "/scan", label: "Scan", icon: "▣" },
  { href: "/menu", label: "Menu", icon: "☰" },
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
