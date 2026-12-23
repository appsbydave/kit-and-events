import { randomUUID } from "node:crypto";
import { beforeAll, describe, expect, it } from "vitest";
import { assertSiteAccess, sitesOf, type SiteTarget } from "@/server/auth/site-access";
import { sql } from "@/server/db";
import type { Permission, Role } from "@/server/permissions";
import { addRequirement, confirmEvent } from "@/server/services/events";
import { homeJobs } from "@/server/services/home";
import { hasPermission } from "@/server/permissions";
import { intakeBulk } from "@/server/services/inventory";
import { reportIssue } from "@/server/services/issues";
import { startStocktake } from "@/server/services/stocktakes";
import { planTransfer } from "@/server/services/transfers";
import { makeEventAt, makeLocation, makeOrg, makeProduct } from "./helpers";

let org: Awaited<ReturnType<typeof makeOrg>>;
let a: string, b: string, shelfA: string, shelfB: string, evA: string, evB: string, evNone: string, allocB: string;
let transfer: string, stocktakeB: string, issueB: string;

const hours = (n: number) => new Date(Date.now() + n * 3600_000).toISOString();
const limited = (role: Role) => ({ organisationId: org.orgId, grants: [{ role, siteId: a }] });
const may = (role: Role, perm: Permission, ...t: SiteTarget[]) =>
  assertSiteAccess(limited(role), perm, t).then(() => true, (e) => { expect(e.message).toMatch(/only covers your own site/); return false; });

beforeAll(async () => {
  org = await makeOrg();
  a = await makeLocation(org.orgId, "Site A", "site");
  b = await makeLocation(org.orgId, "Site B", "site");
  shelfA = await makeLocation(org.orgId, "Shelf A", "shelf", a);
  shelfB = await makeLocation(org.orgId, "Shelf B", "shelf", b);
  const cable = await makeProduct(org.orgId, "Cable", "bulk");
  await intakeBulk(org.admin, { productId: cable, homeLocationId: shelfA, quantity: 10 });
  await intakeBulk(org.admin, { productId: cable, homeLocationId: shelfB, quantity: 10 });
  evA = await makeEventAt(org.admin, hours(24), hours(30), { siteId: a, name: "At A" });
  evB = await makeEventAt(org.admin, hours(24), hours(30), { siteId: b, name: "At B" });
  evNone = await makeEventAt(org.admin, hours(24), hours(30), { name: "Nowhere yet" });
  for (const e of [evA, evB]) {
    await addRequirement(org.admin, { eventId: e, productId: cable, quantity: 2 });
    await confirmEvent(org.admin, e);
  }
  [{ id: allocB }] = await sql<{ id: string }[]>`SELECT id FROM allocations WHERE event_id = ${evB}`;
  transfer = (await planTransfer(org.admin, { productId: cable, homeLocationId: shelfA, quantity: 1, toLocationId: shelfB })).id;
  stocktakeB = (await startStocktake(org.admin, { locationId: shelfB })).id;
  const r = await reportIssue(org.admin, { productId: cable, homeLocationId: shelfB, quantity: 1, kind: "damaged", severity: "low", description: "Frayed", takeOutOfService: true, idempotencyKey: randomUUID() });
  issueB = (r as { id: string }).id;
});

describe("roles limited to one site", () => {
  it("can work on their own site's events only", async () => {
    expect(await may("volunteer", "ops.return", { event: evA })).toBe(true);
    expect(await may("volunteer", "ops.return", { event: evB })).toBe(false);
    expect(await may("volunteer", "ops.return", { event: evNone })).toBe(false);
  });
  it("covers an event held at their site even when the kit comes from another", async () => {
    await sql`UPDATE events SET venue_site_id = ${a} WHERE id = ${evB}`;
    expect(await may("volunteer", "ops.pick", { allocation: allocB })).toBe(true);
    await sql`UPDATE events SET venue_site_id = NULL WHERE id = ${evB}`;
    expect(await may("volunteer", "ops.pick", { allocation: allocB })).toBe(false);
  });
  it("needs every target to be in reach, so a list can't slip another site's line through", async () => {
    expect(await may("volunteer", "ops.pick", { event: evA }, { allocation: allocB })).toBe(false);
  });
  it("the sending site sends a transfer and the receiving site receives it", async () => {
    expect(await may("storekeeper", "transfers.manage", { transferFrom: transfer })).toBe(true);
    expect(await may("storekeeper", "transfers.manage", { transferTo: transfer })).toBe(false);
  });
  it("applies to shelves, stocktakes and problems", async () => {
    expect(await may("storekeeper", "stock.relocate", { location: shelfA })).toBe(true);
    expect(await may("storekeeper", "stock.relocate", { location: shelfA }, { location: shelfB })).toBe(false);
    expect(await may("volunteer", "stocktake.count", { stocktake: stocktakeB })).toBe(false);
    expect(await may("storekeeper", "issues.manage", { issue: issueB })).toBe(false);
  });
  it("doesn't find records from another organisation, or with a made-up id", async () => {
    const other = await makeOrg();
    expect(await sitesOf(other.orgId, { event: evA })).toEqual([]);
    expect(await sitesOf(org.orgId, { event: "not-an-id" })).toEqual([]);
  });
  it("changes nothing for a role that covers all sites", async () => {
    const all = { organisationId: org.orgId, grants: [{ role: "volunteer" as const, siteId: null }] };
    for (const t of [{ event: evB }, { event: evNone }, { allocation: allocB }]) await assertSiteAccess(all, "ops.pick", [t]);
  });
  it("Home only lists jobs they can do", async () => {
    const jobs = await homeJobs(org.orgId, (p, s) => hasPermission(limited("storekeeper").grants, p, s));
    expect(jobs.map((j) => j.title)).toEqual(["Pick kit for At A"]);
  });
});
