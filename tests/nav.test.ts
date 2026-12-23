import { describe, expect, it } from "vitest";
import { activeTab, NAV_GROUPS, visibleGroups } from "@/components/nav-items";
import { currentSection } from "@/components/settings-items";
import { ROLE_PERMISSIONS, type Role } from "@/server/permissions";

const hrefs = (role: Role) => visibleGroups((p) => ROLE_PERMISSIONS[role].has(p)).flatMap((g) => g.items.map((i) => i.href));

describe("navigation", () => {
  it("shows Settings to administrators only", () => {
    expect(hrefs("admin")).toContain("/settings");
    for (const r of ["event_manager", "storekeeper", "volunteer", "read_only"] as Role[]) expect(hrefs(r)).not.toContain("/settings");
  });
  it("gives administrators every screen, each listed once", () => {
    const all = NAV_GROUPS.flatMap((g) => g.items.map((i) => i.href));
    expect(hrefs("admin")).toEqual(all);
    expect(new Set(all).size).toBe(all.length);
  });
  it("lights the right bottom tab", () => {
    expect(activeTab("/")).toBe("/");
    expect(activeTab("/events/abc")).toBe("/events");
    expect(activeTab("/settings/users/1")).toBe("/menu");
    expect(activeTab("/operations")).toBe("/menu");
  });
  it("marks the right section of Settings", () => {
    expect(currentSection("/settings")).toBe("/settings/organisation");
    expect(currentSection("/settings/users/1")).toBe("/settings/people");
    expect(currentSection("/settings/event-defaults")).toBe("/settings/event-defaults");
  });
});
