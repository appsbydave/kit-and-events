import { beforeAll, describe, expect, it } from "vitest";
import { sql } from "@/server/db";
import { addRequirement, confirmEvent } from "@/server/services/events";
import { intakeAsset, intakeBulk } from "@/server/services/inventory";
import { moveIssueStock, reportIssue, reportPickProblem, resolveIssue, updateIssue } from "@/server/services/issues";
import { dispatch, found, markMissing, pick, receiveReturn } from "@/server/services/operations";
import { poolAvailability, requirementStatus } from "@/server/services/reservations";
import { makeEventAt, makeLocation, makeOrg, makeProduct } from "./helpers";

let org: Awaited<ReturnType<typeof makeOrg>>;
let site: string, shelf: string, workshop: string, receiving: string;
let cable: string, amp: string, amp2: string;

beforeAll(async () => {
  org = await makeOrg();
  site = await makeLocation(org.orgId, "Main site", "site");
  shelf = await makeLocation(org.orgId, "Shelf 1", "shelf", site);
  workshop = await makeLocation(org.orgId, "Workshop", "area", site);
  receiving = await makeLocation(org.orgId, "Goods in", "receiving_area", site);
  cable = await makeProduct(org.orgId, "Cable", "bulk");
  const ampProduct = await makeProduct(org.orgId, "Amp", "serialised");
  amp = await intakeAsset(org.admin, { productId: ampProduct, assetCode: "AMP-01", homeLocationId: shelf });
  amp2 = await intakeAsset(org.admin, { productId: ampProduct, assetCode: "AMP-02", homeLocationId: shelf });
  await intakeBulk(org.admin, { productId: cable, homeLocationId: shelf, quantity: 10 });
});

const assetRow = async (id: string) => (await sql`SELECT state, condition, current_location_id, retired_at FROM assets WHERE id = ${id}`)[0];
const issueRow = async (id: string) => (await sql`SELECT * FROM issues WHERE id = ${id}`)[0];
const cableState = async (state: string) =>
  Number((await sql`SELECT coalesce(sum(quantity),0) AS q FROM stock_balances WHERE product_id = ${cable} AND state = ${state}`)[0].q);
const window = { start: new Date("2027-06-01T00:00Z"), end: new Date("2027-06-02T00:00Z") };

describe("Issues from inventory", () => {
  it("quarantines a damaged asset so it can't be reserved, then returns it to service after repair", async () => {
    const ampProduct = (await sql`SELECT product_id FROM assets WHERE id = ${amp}`)[0].product_id;
    const r = await reportIssue(org.admin, { productId: ampProduct, assetId: amp, kind: "damaged", description: "Cracked case", idempotencyKey: "i-1" });
    expect(r.duplicate).toBe(false);
    expect((await reportIssue(org.admin, { productId: ampProduct, assetId: amp, kind: "damaged", description: "Cracked case", idempotencyKey: "i-1" })).duplicate).toBe(true);
    expect(await assetRow(amp)).toMatchObject({ state: "quarantined", condition: "damaged", current_location_id: shelf });
    const avail = await poolAvailability(sql, org.admin, ampProduct, window);
    expect(avail.reduce((s, p) => s + Number(p.capacity), 0)).toBe(1); // only AMP-02 can be booked

    const id = (r as { id: string }).id;
    const [{ count }] = await sql`SELECT count(*)::int FROM issues WHERE organisation_id = ${org.orgId}`;
    expect(count).toBe(1);
    await updateIssue(org.admin, { issueId: id, version: 1, status: "in_repair", severity: "high", assignedTo: org.admin.id, expectedCompletion: "2027-01-10" });
    await expect(updateIssue(org.admin, { issueId: id, version: 1, status: "open", severity: "high" })).rejects.toThrow(/Someone else/);
    await moveIssueStock(org.admin, { issueId: id, toLocationId: workshop });
    expect(await assetRow(amp)).toMatchObject({ state: "quarantined", current_location_id: workshop });
    await expect(resolveIssue(org.admin, { issueId: id, outcome: "repaired", notes: "" })).rejects.toThrow(/notes/);
    await resolveIssue(org.admin, { issueId: id, outcome: "repaired", notes: "New case fitted" });
    expect(await assetRow(amp)).toMatchObject({ state: "stored", condition: "good", current_location_id: shelf });
    expect(await issueRow(id)).toMatchObject({ status: "resolved" });
    const moves = await sql`SELECT movement_type FROM inventory_movements WHERE issue_id = ${id} ORDER BY occurred_at, created_at`;
    expect(moves.map((m) => m.movement_type)).toEqual(["quarantine", "relocate", "release"]);
  });

  it("writes off part of a bulk pool and keeps the rest", async () => {
    const r = await reportIssue(org.admin, { productId: cable, homeLocationId: shelf, quantity: 2, kind: "faulty", description: "Broken pins" });
    expect(await cableState("quarantined")).toBe(2);
    expect(await cableState("stored")).toBe(8);
    await resolveIssue(org.admin, { issueId: (r as { id: string }).id, outcome: "written_off", notes: "Binned" });
    expect(await cableState("quarantined")).toBe(0);
    expect(await cableState("stored")).toBe(8);
    expect((await issueRow((r as { id: string }).id)).status).toBe("written_off");
  });

  it("always takes unsafe kit out of service, and records a note-only issue without moving stock", async () => {
    const ampProduct = (await sql`SELECT product_id FROM assets WHERE id = ${amp2}`)[0].product_id;
    const note = await reportIssue(org.admin, { productId: ampProduct, assetId: amp2, kind: "other", severity: "low", description: "Label peeling", takeOutOfService: false });
    expect((await issueRow((note as { id: string }).id)).held_state).toBeNull();
    expect((await assetRow(amp2)).state).toBe("stored");
    const unsafe = await reportIssue(org.admin, { productId: ampProduct, assetId: amp2, kind: "unsafe", description: "Exposed wire", takeOutOfService: false });
    expect(await issueRow((unsafe as { id: string }).id)).toMatchObject({ held_state: "quarantined", severity: "unsafe" });
    expect((await assetRow(amp2)).state).toBe("quarantined");
    await resolveIssue(org.admin, { issueId: (unsafe as { id: string }).id, outcome: "no_fault", notes: "PAT tested OK" });
    expect((await assetRow(amp2)).state).toBe("stored");
  });
});

describe("Issues from picking and returns", () => {
  it("reporting a pick problem shrinks the reservation so the event shows the shortage", async () => {
    const ev = await makeEventAt(org.admin, "2027-07-01T09:00Z", "2027-07-01T17:00Z", { siteId: site });
    await addRequirement(org.admin, { eventId: ev, productId: cable, quantity: 4 });
    await confirmEvent(org.admin, ev);
    const [a] = await sql`SELECT id FROM allocations WHERE event_id = ${ev} AND product_id = ${cable} AND status <> 'released'`;
    const r = await reportPickProblem(org.admin, { allocationId: a.id, kind: "missing", quantity: 1, description: "Not on the shelf", idempotencyKey: "pp-1" });
    expect((await reportPickProblem(org.admin, { allocationId: a.id, kind: "missing", quantity: 1, description: "x", idempotencyKey: "pp-1" })).duplicate).toBe(true);
    const [after] = await sql`SELECT quantity FROM allocations WHERE id = ${a.id}`;
    expect(Number(after.quantity)).toBe(3);
    const status = await requirementStatus(sql, org.admin, ev);
    expect(status.find((s) => s.productId === cable)?.shortage).toBe(1);
    expect(await issueRow((r as { id: string }).id)).toMatchObject({ kind: "missing", held_state: "missing", event_id: ev });
    // Found later in the store: back on the shelf.
    await resolveIssue(org.admin, { issueId: (r as { id: string }).id, outcome: "found", notes: "Was behind the box" });
    expect(await cableState("missing")).toBe(0);
  });

  it("a damaged return raises an issue; a missing item found through the event closes its issue", async () => {
    const ev = await makeEventAt(org.admin, "2027-08-01T09:00Z", "2027-08-01T17:00Z", { siteId: site });
    await addRequirement(org.admin, { eventId: ev, productId: cable, quantity: 3 });
    await confirmEvent(org.admin, ev);
    const [a] = await sql`SELECT id FROM allocations WHERE event_id = ${ev} AND product_id = ${cable} AND status <> 'released'`;
    await pick(org.admin, { allocationId: a.id });
    await dispatch(org.admin, { allocationId: a.id });
    await receiveReturn(org.admin, { allocationId: a.id, quantity: 1, condition: "damaged", note: "Trodden on", toLocationId: receiving });
    await markMissing(org.admin, { allocationId: a.id, quantity: 1, note: "Left at venue?" });
    const issues = await sql`SELECT id, kind, held_state, stock_location_id, status FROM issues WHERE event_id = ${ev} ORDER BY reported_at`;
    expect(issues.map((i) => [i.kind, i.held_state])).toEqual([["damaged", "quarantined"], ["missing", "missing"]]);
    expect(issues[0].stock_location_id).toBe(receiving);
    await expect(resolveIssue(org.admin, { issueId: issues[1].id, outcome: "found", notes: "x" })).rejects.toThrow(/Returns tab/);
    await found(org.admin, { allocationId: a.id, quantity: 1 });
    expect((await issueRow(issues[1].id)).status).toBe("resolved");
    await resolveIssue(org.admin, { issueId: issues[0].id, outcome: "repaired", notes: "Re-soldered" });
    expect(await cableState("quarantined")).toBe(0);
  });
});
