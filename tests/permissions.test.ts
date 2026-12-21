import { describe, expect, it } from "vitest";
import { hasPermission } from "@/server/permissions";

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
});
