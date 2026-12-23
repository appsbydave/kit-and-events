import type { Permission } from "@/server/permissions";
import type { IconName } from "./Icon";

export interface SettingsSection {
  href: string;
  label: string;
  detail: string;
  icon: IconName;
  /** Hidden from people without this permission (the page itself still checks on the server). */
  perm?: Permission;
}

/** Every section of Settings, once: the list on a phone and the side menu on a computer both read this. */
export const SETTINGS_SECTIONS: SettingsSection[] = [
  { href: "/settings/organisation", label: "Organisation", detail: "Name, app name and logo", icon: "tag", perm: "settings.manage" },
  { href: "/settings/people", label: "People and roles", detail: "Who can sign in, and what they can do", icon: "people", perm: "users.manage" },
  { href: "/settings/planning-center", label: "Planning Center", detail: "Bring in your events", icon: "link", perm: "settings.manage" },
  { href: "/settings/event-defaults", label: "Event defaults", detail: "Time to check kit after an event", icon: "clock", perm: "settings.manage" },
  { href: "/account", label: "My account", detail: "Your password, and signing out", icon: "user" },
];

/** Which section a page belongs to. On a computer, Settings itself opens on Organisation. */
export function currentSection(path: string): string | undefined {
  if (path === "/settings") return "/settings/organisation";
  if (path.startsWith("/settings/users/")) return "/settings/people";
  return SETTINGS_SECTIONS.find((s) => path === s.href)?.href;
}
