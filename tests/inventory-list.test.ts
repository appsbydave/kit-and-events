import { beforeAll, describe, expect, it } from "vitest";
import { inventoryList } from "@/server/services/catalogue";
import { intakeBulk } from "@/server/services/inventory";
import { makeLocation, makeOrg, makeProduct } from "./helpers";

let org: Awaited<ReturnType<typeof makeOrg>>;
let north: string, south: string;

beforeAll(async () => {
  org = await makeOrg();
  north = await makeLocation(org.orgId, "North", "site");
  south = await makeLocation(org.orgId, "South", "site");
  const cupboard = await makeLocation(org.orgId, "Cupboard", "cupboard", north);
  const loft = await makeLocation(org.orgId, "Loft", "room", south);
  const cable = await makeProduct(org.orgId, "Cable", "bulk");
  await makeProduct(org.orgId, "Never stocked", "bulk");
  await intakeBulk(org.admin, { productId: cable, homeLocationId: cupboard, quantity: 10 });
  await intakeBulk(org.admin, { productId: cable, homeLocationId: loft, quantity: 3 });
});

describe("Inventory list: where things are kept", () => {
  it("names the place that keeps most of it, and lists each item once", async () => {
    const rows = await inventoryList(org.admin, {});
    expect(rows.map((r) => [r.name, r.place, r.places])).toEqual([["Cable", "North → Cupboard", 2], ["Never stocked", null, 0]]);
    expect(Number(rows[0].in_store)).toBe(13);
  });

  it("names the place within the chosen site", async () => {
    const [row] = await inventoryList(org.admin, { siteId: south });
    expect([row.place, row.places]).toEqual(["South → Loft", 2]);
  });
});
