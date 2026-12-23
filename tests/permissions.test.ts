import { describe, expect, it } from "vitest";
import { hasPermission, limitedSites } from "@/server/permissions";

describe("permissions (spec test 23, matrix level)", () => {
  it("volunteers can pick/return but not adjust stock, manage catalogue or settings", () => {
    const g = [{ role: "volunteer" as const, siteId: null }];
    expect(hasPermission(g, "ops.pick")).toBe(true);
    expect(hasPermission(g, "ops.putaway")).toBe(true);
    for (const p of ["stock.adjust", "catalogue.manage", "settings.manage", "catalogue.view_financial", "audit.view"] as const)
      expect(hasPermission(g, p)).toBe(false);
  });
  it("read-only users cannot change anything", () => {
    const g = [{ role: "read_only" as const, siteId: null }];
    expect(hasPermission(g, "events.view")).toBe(true);
    expect(hasPermission(g, "ops.pick")).toBe(false);
    expect(hasPermission(g, "events.manage")).toBe(false);
  });
  it("site-scoped grants only apply to that site", () => {
    const g = [{ role: "storekeeper" as const, siteId: "site-a" }];
    expect(hasPermission(g, "ops.dispatch", "site-a")).toBe(true);
    expect(hasPermission(g, "ops.dispatch", "site-b")).toBe(false);
  });
  it("a limited role counts at any of a record's sites, but not where there are none", () => {
    const g = [{ role: "storekeeper" as const, siteId: "site-a" }];
    expect(hasPermission(g, "ops.dispatch", ["site-b", "site-a"])).toBe(true);
    expect(hasPermission(g, "ops.dispatch", ["site-b", null])).toBe(false);
    expect(hasPermission(g, "ops.dispatch", [])).toBe(false);
    expect(hasPermission(g, "ops.dispatch", null)).toBe(false);
  });
  it("an administrator limited to one site can't manage what every site shares", () => {
    const g = [{ role: "admin" as const, siteId: "site-a" }];
    for (const p of ["users.manage", "settings.manage", "data.import", "catalogue.manage"] as const) {
      expect(hasPermission(g, p)).toBe(false);
      expect(hasPermission(g, p, "site-a")).toBe(false);
      expect(hasPermission([{ role: "admin", siteId: null }], p)).toBe(true);
    }
    expect(hasPermission(g, "stock.adjust", "site-a")).toBe(true);
  });
  it("lists the sites a permission is limited to, or null for all", () => {
    expect(limitedSites([{ role: "event_manager", siteId: "a" }, { role: "volunteer", siteId: null }], "events.manage")).toEqual(["a"]);
    expect(limitedSites([{ role: "event_manager", siteId: "a" }, { role: "admin", siteId: null }], "events.manage")).toBeNull();
  });
});
