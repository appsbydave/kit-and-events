import { beforeAll, describe, expect, it } from "vitest";
import { sql } from "@/server/db";
import { ROLE_PERMISSIONS, type Permission, type Role } from "@/server/permissions";
import { addRequirement, confirmEvent } from "@/server/services/events";
import { homeJobs } from "@/server/services/home";
import { intakeBulk } from "@/server/services/inventory";
import { dispatch, pick, receiveReturn } from "@/server/services/operations";
import { makeEventAt, makeLocation, makeOrg, makeProduct } from "./helpers";

const as = (role: Role) => (p: Permission) => ROLE_PERMISSIONS[role].has(p);
const hours = (n: number) => new Date(Date.now() + n * 3600_000).toISOString();

let org: Awaited<ReturnType<typeof makeOrg>>;
let xlr: string, shelf: string, receiving: string, ev: string, alloc: string;
const jobs = (role: Role) => homeJobs(org.orgId, as(role));

beforeAll(async () => {
  org = await makeOrg();
  const site = await makeLocation(org.orgId, "Main site", "site");
  shelf = await makeLocation(org.orgId, "Pentland Cupboard", "cupboard", site);
  receiving = await makeLocation(org.orgId, "Goods in", "receiving_area", site);
  xlr = await makeProduct(org.orgId, "XLR", "bulk");
  await intakeBulk(org.admin, { productId: xlr, homeLocationId: shelf, quantity: 10 });
  ev = await makeEventAt(org.admin, hours(24), hours(30), { siteId: site, name: "Sunday Service" });
});

describe("Home: what needs doing", () => {
  it("has nothing to say about an empty organisation", async () => {
    const other = await makeOrg();
    expect(await homeJobs(other.orgId, as("admin"))).toEqual([]);
  });

  it("asks a manager, not a volunteer, to finish a draft kit list", async () => {
    await addRequirement(org.admin, { eventId: ev, productId: xlr, quantity: 4 });
    expect((await jobs("event_manager")).map((j) => j.kind)).toEqual(["kit_list"]);
    expect(await jobs("volunteer")).toEqual([]);
  });

  it("then asks for picking, with the first cupboard to go to, and never bothers read-only users", async () => {
    await confirmEvent(org.admin, ev);
    [{ id: alloc }] = await sql<{ id: string }[]>`SELECT id FROM allocations WHERE event_id = ${ev}`;
    const [j] = await jobs("volunteer");
    expect(j).toMatchObject({ kind: "pick", detail: "0 of 1 picked. First stop: Pentland Cupboard", action: "Start picking", progress: { done: 0, total: 1 } });
    expect(await jobs("read_only")).toEqual([]);
  });

  it("asks a storekeeper to send out what is picked", async () => {
    await pick(org.admin, { allocationId: alloc, quantity: 4 });
    expect((await jobs("storekeeper")).map((j) => j.kind)).toEqual(["send"]);
    expect(await jobs("volunteer")).toEqual([]);
  });

  it("stays quiet while kit is at the event, then puts an overdue return first", async () => {
    await dispatch(org.admin, { allocationId: alloc, quantity: 4 });
    expect(await jobs("storekeeper")).toEqual([]);
    await sql`UPDATE events SET prep_start = now() - interval '9 hours', start_at = now() - interval '8 hours', end_at = now() - interval '3 hours', return_due = now() - interval '1 hour' WHERE id = ${ev}`;
    const [j] = await jobs("volunteer");
    expect(j).toMatchObject({ kind: "return", overdue: true, atLabel: "Was due" });
  });

  it("asks for returned kit to be put away", async () => {
    await receiveReturn(org.admin, { allocationId: alloc, quantity: 4, condition: "good", toLocationId: receiving });
    const list = await jobs("volunteer");
    expect(list.map((j) => j.kind)).toEqual(["put_away"]);
    expect(list[0].title).toBe("Put away 4 items");
  });
});
