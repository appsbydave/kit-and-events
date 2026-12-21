import { beforeAll, describe, expect, it } from "vitest";
import { sql } from "@/server/db";
import { intakeAsset, intakeBulk } from "@/server/services/inventory";
import { addRequirement, cancelEvent, confirmEvent } from "@/server/services/events";
import {
  closeEvent, consume, dispatch, found, markMissing, pick, putAway, receiveReturn, reconciliation, unpick,
} from "@/server/services/operations";
import { makeEventAt, makeLocation, makeOrg, makeProduct } from "./helpers";

let org: Awaited<ReturnType<typeof makeOrg>>;
let site: string, shelf: string, staging: string, receiving: string, otherShelf: string;
let xlr: string, tape: string, speaker: string;

beforeAll(async () => {
  org = await makeOrg();
  site = await makeLocation(org.orgId, "Main site", "site");
  shelf = await makeLocation(org.orgId, "Shelf 1", "shelf", site);
  otherShelf = await makeLocation(org.orgId, "Shelf 9", "shelf", site);
  staging = await makeLocation(org.orgId, "Prep area", "prep_area", site);
  receiving = await makeLocation(org.orgId, "Goods in", "receiving_area", site);
  xlr = await makeProduct(org.orgId, "XLR", "bulk");
  tape = await makeProduct(org.orgId, "Tape", "consumable", { allowsDecimal: true });
  speaker = await makeProduct(org.orgId, "Speaker", "serialised");
  await intakeBulk(org.admin, { productId: xlr, homeLocationId: shelf, quantity: 10 });
  await intakeBulk(org.admin, { productId: tape, homeLocationId: shelf, quantity: 5 });
  await intakeAsset(org.admin, { productId: speaker, assetCode: "SPK-01", homeLocationId: shelf });
});

const alloc = async (eventId: string, productId: string) => {
  const [a] = await sql`SELECT * FROM allocations WHERE event_id = ${eventId} AND product_id = ${productId} AND status <> 'released'`;
  return a;
};
const balances = (productId: string) =>
  sql<{ state: string; current_location_id: string | null; custody_event_id: string | null; quantity: number }[]>`
    SELECT state, current_location_id, custody_event_id, quantity FROM stock_balances WHERE product_id = ${productId} ORDER BY state`;
const total = async (productId: string) => (await balances(productId)).reduce((s, b) => s + Number(b.quantity), 0);

async function confirmedEvent(start: string, end: string, lines: [string, number][]) {
  const ev = await makeEventAt(org.admin, start, end, { siteId: site });
  for (const [p, q] of lines) await addRequirement(org.admin, { eventId: ev, productId: p, quantity: q });
  await confirmEvent(org.admin, ev);
  return ev;
}

describe("Tests 8-11: picking and dispatch", () => {
  it("picks partially, refuses over-picking, ignores a double-tap and dispatches only what was picked", async () => {
    const ev = await confirmedEvent("2027-02-01T09:00Z", "2027-02-01T17:00Z", [[xlr, 6]]);
    const a = await alloc(ev, xlr);
    await pick(org.admin, { allocationId: a.id, quantity: 4, toLocationId: staging, idempotencyKey: "pick-1" });
    const again = await pick(org.admin, { allocationId: a.id, quantity: 4, toLocationId: staging, idempotencyKey: "pick-1" });
    expect(again.duplicate).toBe(true);
    await expect(pick(org.admin, { allocationId: a.id, quantity: 3 })).rejects.toThrow(/Only 2/);
    expect(Number((await alloc(ev, xlr)).qty_picked)).toBe(4);
    const picked = (await balances(xlr)).find((b) => b.state === "picked");
    expect(picked).toMatchObject({ current_location_id: staging, custody_event_id: ev });
    await expect(dispatch(org.admin, { allocationId: a.id, quantity: 5 })).rejects.toThrow(/Only 4/);
    await unpick(org.admin, { allocationId: a.id, quantity: 1 });
    await dispatch(org.admin, { allocationId: a.id, quantity: 3 });
    const after = await alloc(ev, xlr);
    expect([Number(after.qty_picked), Number(after.qty_dispatched)]).toEqual([3, 3]);
    expect((await balances(xlr)).find((b) => b.state === "dispatched")?.custody_event_id).toBe(ev);
    expect(await total(xlr)).toBe(10); // nothing created or lost
    const [e] = await sql`SELECT status FROM events WHERE id = ${ev}`;
    expect(e.status).toBe("dispatched");
  });
});

describe("Tests 12-16: returns, inspection and put-away", () => {
  it("returns straight to the shelf, to goods-in, damaged to quarantine, and puts away elsewhere truthfully", async () => {
    const ev = await confirmedEvent("2027-03-01T09:00Z", "2027-03-01T17:00Z", [[xlr, 6]]);
    const a = await alloc(ev, xlr);
    await pick(org.admin, { allocationId: a.id });
    await dispatch(org.admin, { allocationId: a.id });
    // Ending the event changes nothing physically.
    expect(Number((await alloc(ev, xlr)).qty_returned)).toBe(0);

    await receiveReturn(org.admin, { allocationId: a.id, quantity: 2, putAway: true });
    await receiveReturn(org.admin, { allocationId: a.id, quantity: 2, toLocationId: receiving });
    await expect(receiveReturn(org.admin, { allocationId: a.id, quantity: 1, condition: "damaged" })).rejects.toThrow(/Describe/);
    await receiveReturn(org.admin, { allocationId: a.id, quantity: 1, condition: "damaged", toLocationId: receiving, note: "Connector bent" });
    let r = await reconciliation(sql, org.admin, ev);
    expect(r.totals).toMatchObject({ outstanding: 1, awaitingPutAway: 2, damaged: 1 });
    expect(r.clean).toBe(false);

    await putAway(org.admin, { allocationId: a.id, quantity: 1 });
    await putAway(org.admin, { allocationId: a.id, quantity: 1, toLocationId: otherShelf });
    const stored = (await balances(xlr)).filter((b) => b.state === "stored");
    expect(stored.find((b) => b.current_location_id === otherShelf)?.quantity).toBeDefined(); // not in home location
    const q = (await balances(xlr)).find((b) => b.state === "quarantined");
    expect(Number(q?.quantity)).toBe(1);

    await markMissing(org.admin, { allocationId: a.id, quantity: 1, note: "Not in the van" });
    r = await reconciliation(sql, org.admin, ev);
    expect(r.totals).toMatchObject({ outstanding: 0, awaitingPutAway: 0, missing: 1 });
    await expect(closeEvent({ ...org.admin, canOverride: false }, { eventId: ev })).rejects.toThrow(/exception/);
    await found(org.admin, { allocationId: a.id, quantity: 1, toLocationId: receiving });
    await putAway(org.admin, { allocationId: a.id, quantity: 1 });
    r = await reconciliation(sql, org.admin, ev);
    expect(r.clean).toBe(true);
    await closeEvent({ ...org.admin, canOverride: false }, { eventId: ev });
    const [e] = await sql`SELECT status FROM events WHERE id = ${ev}`;
    expect(e.status).toBe("closed");
    expect(await total(xlr)).toBe(10);
  });

  it("handles individually tracked assets end to end, including damage", async () => {
    const ev = await confirmedEvent("2027-04-01T09:00Z", "2027-04-01T17:00Z", [[speaker, 1]]);
    const a = await alloc(ev, speaker);
    await pick(org.admin, { allocationId: a.id, toLocationId: staging });
    await dispatch(org.admin, { allocationId: a.id });
    let [asset] = await sql`SELECT state, custody_event_id, current_location_id FROM assets WHERE product_id = ${speaker}`;
    expect(asset).toMatchObject({ state: "dispatched", custody_event_id: ev, current_location_id: null });
    await receiveReturn(org.admin, { allocationId: a.id, condition: "faulty", note: "Crackles", toLocationId: receiving });
    [asset] = await sql`SELECT state, condition, current_location_id FROM assets WHERE product_id = ${speaker}`;
    expect(asset).toMatchObject({ state: "quarantined", condition: "faulty", current_location_id: receiving });
  });
});

describe("Test 17: consumables", () => {
  it("uses up consumables, returns the rest, and refuses 'used' for non-consumables", async () => {
    const ev = await confirmedEvent("2027-05-01T09:00Z", "2027-05-01T17:00Z", [[tape, 2], [xlr, 1]]);
    const t = await alloc(ev, tape);
    await pick(org.admin, { allocationId: t.id });
    await dispatch(org.admin, { allocationId: t.id });
    await consume(org.admin, { allocationId: t.id, quantity: 1.5 });
    await receiveReturn(org.admin, { allocationId: t.id, quantity: 0.5, putAway: true });
    expect(await total(tape)).toBe(3.5);
    const x = await alloc(ev, xlr);
    await pick(org.admin, { allocationId: x.id });
    await dispatch(org.admin, { allocationId: x.id });
    await expect(consume(org.admin, { allocationId: x.id, quantity: 1 })).rejects.toThrow(/not a consumable/);
  });
});

describe("Test 20: cancellation after dispatch", () => {
  it("keeps dispatched items outstanding and still allows returns", async () => {
    const ev = await confirmedEvent("2027-06-01T09:00Z", "2027-06-01T17:00Z", [[xlr, 2]]);
    const a = await alloc(ev, xlr);
    await pick(org.admin, { allocationId: a.id });
    await dispatch(org.admin, { allocationId: a.id });
    await cancelEvent(org.admin, ev, "Rained off");
    expect((await alloc(ev, xlr))?.status).not.toBe("released");
    await expect(pick(org.admin, { allocationId: a.id, quantity: 1 })).rejects.toThrow();
    await receiveReturn(org.admin, { allocationId: a.id, putAway: true });
    expect((await reconciliation(sql, org.admin, ev)).clean).toBe(true);
  });
});
