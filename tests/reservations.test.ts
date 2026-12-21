import { beforeAll, describe, expect, it } from "vitest";
import postgres from "postgres";
import { sql } from "@/server/db";
import { DomainError } from "@/server/errors";
import { correctBulk, intakeAsset, intakeBulk, relocate } from "@/server/services/inventory";
import {
  poolAvailability,
  releaseAllocation,
  requirementStatus,
  reserveAsset,
  reserveBulk,
} from "@/server/services/reservations";
import {
  addRequirement,
  applyKit,
  cancelEvent,
  confirmEvent,
  duplicateEvent,
  updateEvent,
} from "@/server/services/events";
import { makeEventAt, makeLocation, makeOrg, makeProduct } from "./helpers";

let org: Awaited<ReturnType<typeof makeOrg>>;
let balerno: string, avShelf: string, mainRack: string, livingston: string, techStore: string;

beforeAll(async () => {
  org = await makeOrg();
  // Test 1: two sites with nested locations
  balerno = await makeLocation(org.orgId, "Balerno", "site");
  const building = await makeLocation(org.orgId, "Main storage building", "building", balerno);
  const avStore = await makeLocation(org.orgId, "AV store", "room", building);
  const cupA = await makeLocation(org.orgId, "Cupboard A", "cupboard", avStore);
  avShelf = await makeLocation(org.orgId, "Shelf 2", "shelf", cupA);
  mainRack = await makeLocation(org.orgId, "Rack 3", "rack", building);
  livingston = await makeLocation(org.orgId, "Livingston", "site");
  const church = await makeLocation(org.orgId, "Church building", "building", livingston);
  techStore = await makeLocation(org.orgId, "Technical store", "room", church);
});

describe("Test 1: multi-site inventory", () => {
  it("tracks bulk stock per pool and totals across sites", async () => {
    const xlr = await makeProduct(org.orgId, "XLR 5m", "bulk");
    await intakeBulk(org.admin, { productId: xlr, homeLocationId: avShelf, quantity: 20 });
    await intakeBulk(org.admin, { productId: xlr, homeLocationId: techStore, quantity: 10 });
    const pools = await poolAvailability(sql, org.admin, xlr, { start: new Date("2027-01-01"), end: new Date("2027-01-02") });
    expect(pools.map((p) => p.capacity).sort()).toEqual([10, 20]);
    expect(pools.find((p) => p.poolLocationId === avShelf)!.poolLocationName).toBe(
      "Balerno → Main storage building → AV store → Cupboard A → Shelf 2",
    );
    const [{ total }] = await sql`SELECT sum(quantity)::int AS total FROM stock_balances WHERE product_id = ${xlr}`;
    expect(total).toBe(30);
    const [{ n }] = await sql`SELECT count(*)::int AS n FROM inventory_movements WHERE product_id = ${xlr} AND movement_type = 'intake'`;
    expect(n).toBe(2);
  });

  it("locations know their site and cannot be moved inside themselves", async () => {
    const [shelf] = await sql`SELECT site_id, depth FROM locations WHERE id = ${avShelf}`;
    expect(shelf.site_id).toBe(balerno);
    expect(shelf.depth).toBe(4);
    await expect(sql`UPDATE locations SET parent_id = ${avShelf} WHERE id = ${balerno}`).rejects.toThrow();
    const [mid] = await sql`SELECT parent_id FROM locations WHERE id = ${avShelf}`;
    await expect(sql`UPDATE locations SET parent_id = ${avShelf} WHERE id = ${mid.parent_id}`).rejects.toThrow(/inside itself/);
    await expect(sql`DELETE FROM locations WHERE id = ${avShelf}`).rejects.toThrow(/archive/);
  });

  it("prevents negative stock and requires a reason for corrections", async () => {
    const tape = await makeProduct(org.orgId, "Gaffer tape", "consumable");
    await intakeBulk(org.admin, { productId: tape, homeLocationId: mainRack, quantity: 3 });
    await expect(correctBulk(org.admin, { productId: tape, homeLocationId: mainRack, delta: -5, reason: "count" })).rejects.toThrow(
      /Not enough stock/,
    );
    await expect(correctBulk(org.admin, { productId: tape, homeLocationId: mainRack, delta: -1, reason: " " })).rejects.toThrow(/reason/);
    await correctBulk(org.admin, { productId: tape, homeLocationId: mainRack, delta: -1, reason: "Stock count" });
    const [{ q }] = await sql`SELECT sum(quantity)::int AS q FROM stock_balances WHERE product_id = ${tape}`;
    expect(q).toBe(2);
  });

  it("whole-number products reject fractional quantities", async () => {
    const stand = await makeProduct(org.orgId, "Mic stand", "bulk");
    await expect(intakeBulk(org.admin, { productId: stand, homeLocationId: mainRack, quantity: 1.5 })).rejects.toThrow(/whole number/);
  });

  it("movement ledger is append-only", async () => {
    await expect(sql`UPDATE inventory_movements SET quantity = 99`).rejects.toThrow(/append-only/);
    await expect(sql`DELETE FROM inventory_movements`).rejects.toThrow(/append-only/);
  });

  it("relocation does not change home location and flags misplaced stock as at risk", async () => {
    const box = await makeProduct(org.orgId, "Games box", "bulk");
    await intakeBulk(org.admin, { productId: box, homeLocationId: avShelf, quantity: 3 });
    await relocate(org.admin, { productId: box, homeLocationId: avShelf, fromLocationId: avShelf, toLocationId: mainRack, quantity: 1 });
    const pools = await poolAvailability(sql, org.admin, box, { start: new Date("2027-01-01"), end: new Date("2027-01-02") });
    expect(pools).toHaveLength(1);
    expect(pools[0].poolLocationId).toBe(avShelf);
    expect(pools[0].readyNow).toBe(2);
    expect(pools[0].atRisk).toBe(1);
  });

  it("duplicate requests with the same idempotency key are applied once (test 18)", async () => {
    const lead = await makeProduct(org.orgId, "Extension lead", "bulk");
    const key = "intake-" + lead;
    const a = await intakeBulk(org.admin, { productId: lead, homeLocationId: mainRack, quantity: 5, idempotencyKey: key });
    const b = await intakeBulk(org.admin, { productId: lead, homeLocationId: mainRack, quantity: 5, idempotencyKey: key });
    const c = await Promise.all([1, 2, 3].map(() => intakeBulk(org.admin, { productId: lead, homeLocationId: mainRack, quantity: 5, idempotencyKey: key })));
    expect(a.duplicate).toBe(false);
    expect(b.duplicate).toBe(true);
    expect(c.every((x) => x.duplicate)).toBe(true);
    const [{ q }] = await sql`SELECT sum(quantity)::int AS q FROM stock_balances WHERE product_id = ${lead}`;
    expect(q).toBe(5);
  });
});

describe("Test 4: serialised double-booking prevention", () => {
  it("blocks overlapping reservations of the same asset, allows non-overlapping with turnaround", async () => {
    const desk = await makeProduct(org.orgId, "Mixing desk", "serialised");
    const asset = await intakeAsset(org.admin, { productId: desk, assetCode: "MIX-" + desk.slice(0, 4), homeLocationId: avShelf });
    const e1 = await makeEventAt(org.admin, "2027-02-06T09:00Z", "2027-02-06T17:00Z", { turnaround: 60 }); // reserved until 18:00
    const e2 = await makeEventAt(org.admin, "2027-02-06T16:00Z", "2027-02-06T20:00Z");
    const e3 = await makeEventAt(org.admin, "2027-02-06T17:30Z", "2027-02-06T20:00Z"); // inside turnaround
    const e4 = await makeEventAt(org.admin, "2027-02-06T18:00Z", "2027-02-06T21:00Z"); // touches end of turnaround
    await reserveAsset(org.admin, { eventId: e1, assetId: asset });
    await expect(reserveAsset(org.admin, { eventId: e2, assetId: asset })).rejects.toThrow(/already reserved/);
    await expect(reserveAsset(org.admin, { eventId: e3, assetId: asset })).rejects.toThrow(/already reserved/);
    await expect(reserveAsset(org.admin, { eventId: e4, assetId: asset })).resolves.toBeTruthy();
    const [{ n }] = await sql`SELECT count(*)::int AS n FROM allocations WHERE asset_id = ${asset} AND status <> 'released'`;
    expect(n).toBe(2);
  });

  it("moving an event onto a clashing period is rejected", async () => {
    const proj = await makeProduct(org.orgId, "Projector", "serialised");
    const asset = await intakeAsset(org.admin, { productId: proj, assetCode: "PRJ-" + proj.slice(0, 4), homeLocationId: avShelf });
    const e1 = await makeEventAt(org.admin, "2027-03-01T09:00Z", "2027-03-01T12:00Z");
    const e2 = await makeEventAt(org.admin, "2027-03-02T09:00Z", "2027-03-02T12:00Z");
    await reserveAsset(org.admin, { eventId: e1, assetId: asset });
    await reserveAsset(org.admin, { eventId: e2, assetId: asset });
    const [ev] = await sql`SELECT version FROM events WHERE id = ${e2}`;
    await expect(
      updateEvent(org.admin, e2, ev.version, {
        name: "Moved",
        prepStart: "2027-03-01T10:00Z",
        startAt: "2027-03-01T10:00Z",
        endAt: "2027-03-01T11:00Z",
        returnDue: "2027-03-01T11:00Z",
        turnaroundMinutes: 0,
      }),
    ).rejects.toThrow(/already reserved/);
    // stale edit detection
    await expect(
      updateEvent(org.admin, e2, ev.version - 1, {
        name: "Stale", prepStart: "2027-03-05T10:00Z", startAt: "2027-03-05T10:00Z", endAt: "2027-03-05T11:00Z", returnDue: "2027-03-05T11:00Z",
      }),
    ).rejects.toThrow(/Someone else changed/);
  });
});

describe("Test 5: quantity availability uses peak overlapping demand", () => {
  it("allows +4 but not +5 when two non-overlapping bookings of 6 exist in a pool of 10", async () => {
    const chair = await makeProduct(org.orgId, "Chair", "bulk");
    await intakeBulk(org.admin, { productId: chair, homeLocationId: mainRack, quantity: 10 });
    const a = await makeEventAt(org.admin, "2027-04-01T09:00Z", "2027-04-01T12:00Z");
    const b = await makeEventAt(org.admin, "2027-04-01T12:00Z", "2027-04-01T15:00Z"); // touches a
    const big = await makeEventAt(org.admin, "2027-04-01T08:00Z", "2027-04-01T18:00Z");
    await reserveBulk(org.admin, { eventId: a, productId: chair, poolLocationId: mainRack, quantity: 6 });
    await reserveBulk(org.admin, { eventId: b, productId: chair, poolLocationId: mainRack, quantity: 6 });
    await expect(reserveBulk(org.admin, { eventId: big, productId: chair, poolLocationId: mainRack, quantity: 5 })).rejects.toThrow(/Only 4 available/);
    await expect(reserveBulk(org.admin, { eventId: big, productId: chair, poolLocationId: mainRack, quantity: 4 })).resolves.toBeTruthy();
  });

  it("genuinely overlapping bookings are summed", async () => {
    const table = await makeProduct(org.orgId, "Table", "bulk");
    await intakeBulk(org.admin, { productId: table, homeLocationId: mainRack, quantity: 10 });
    const a = await makeEventAt(org.admin, "2027-04-02T09:00Z", "2027-04-02T13:00Z");
    const b = await makeEventAt(org.admin, "2027-04-02T12:00Z", "2027-04-02T15:00Z");
    await reserveBulk(org.admin, { eventId: a, productId: table, poolLocationId: mainRack, quantity: 6 });
    await expect(reserveBulk(org.admin, { eventId: b, productId: table, poolLocationId: mainRack, quantity: 5 })).rejects.toThrow(/Only 4/);
  });

  it("quarantined stock is not available", async () => {
    const lamp = await makeProduct(org.orgId, "Uplighter", "bulk");
    await intakeBulk(org.admin, { productId: lamp, homeLocationId: mainRack, quantity: 4 });
    await sql`UPDATE stock_balances SET quantity = 3 WHERE product_id = ${lamp}`;
    await sql`INSERT INTO stock_balances (organisation_id, product_id, home_location_id, current_location_id, state, quantity)
              VALUES (${org.orgId}, ${lamp}, ${mainRack}, ${mainRack}, 'quarantined', 1)`;
    const e = await makeEventAt(org.admin, "2027-04-03T09:00Z", "2027-04-03T13:00Z");
    await expect(reserveBulk(org.admin, { eventId: e, productId: lamp, poolLocationId: mainRack, quantity: 4 })).rejects.toThrow(/Only 3/);
  });
});

describe("Test 7: concurrent booking of the final item", () => {
  it("only one of two simultaneous bulk reservations for the last units succeeds", async () => {
    const cable = await makeProduct(org.orgId, "IEC cable", "bulk");
    await intakeBulk(org.admin, { productId: cable, homeLocationId: mainRack, quantity: 2 });
    const e1 = await makeEventAt(org.admin, "2027-05-01T09:00Z", "2027-05-01T12:00Z");
    const e2 = await makeEventAt(org.admin, "2027-05-01T10:00Z", "2027-05-01T13:00Z");
    // Two separate connection pools = two independent users/servers.
    const s1 = postgres(process.env.DATABASE_URL!, { max: 2, onnotice: () => {} });
    const s2 = postgres(process.env.DATABASE_URL!, { max: 2, onnotice: () => {} });
    try {
      const results = await Promise.allSettled([
        reserveBulk(org.admin, { eventId: e1, productId: cable, poolLocationId: mainRack, quantity: 2 }, s1),
        reserveBulk(org.admin, { eventId: e2, productId: cable, poolLocationId: mainRack, quantity: 2 }, s2),
      ]);
      expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
      const rejected = results.find((r) => r.status === "rejected") as PromiseRejectedResult;
      expect(rejected.reason).toBeInstanceOf(DomainError);
    } finally {
      await s1.end();
      await s2.end();
    }
  });

  it("only one of two simultaneous reservations of the same asset succeeds", async () => {
    const mic = await makeProduct(org.orgId, "Radio mic", "serialised");
    const asset = await intakeAsset(org.admin, { productId: mic, assetCode: "RM-" + mic.slice(0, 4), homeLocationId: avShelf });
    const e1 = await makeEventAt(org.admin, "2027-05-02T09:00Z", "2027-05-02T12:00Z");
    const e2 = await makeEventAt(org.admin, "2027-05-02T10:00Z", "2027-05-02T13:00Z");
    const s1 = postgres(process.env.DATABASE_URL!, { max: 2, onnotice: () => {} });
    const s2 = postgres(process.env.DATABASE_URL!, { max: 2, onnotice: () => {} });
    try {
      const results = await Promise.allSettled([
        reserveAsset(org.admin, { eventId: e1, assetId: asset }, s1),
        reserveAsset(org.admin, { eventId: e2, assetId: asset }, s2),
      ]);
      expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    } finally {
      await s1.end();
      await s2.end();
    }
  });
});

describe("Tests 2, 3, 6: kits, overlapping requirements and shortages", () => {
  let kitId: string, speaker: string, xlr: string, mic: string, standP: string;

  beforeAll(async () => {
    speaker = await makeProduct(org.orgId, "Active speaker", "serialised");
    xlr = await makeProduct(org.orgId, "XLR 5m (kit test)", "bulk");
    mic = await makeProduct(org.orgId, "SM58", "serialised");
    standP = await makeProduct(org.orgId, "Speaker stand", "bulk");
    for (let i = 0; i < 4; i++) await intakeAsset(org.admin, { productId: speaker, assetCode: `SPK-${speaker.slice(0, 4)}-${i}`, homeLocationId: avShelf });
    for (let i = 0; i < 3; i++) await intakeAsset(org.admin, { productId: mic, assetCode: `MIC-${mic.slice(0, 4)}-${i}`, homeLocationId: avShelf });
    await intakeBulk(org.admin, { productId: xlr, homeLocationId: avShelf, quantity: 8 });
    await intakeBulk(org.admin, { productId: xlr, homeLocationId: techStore, quantity: 6 });
    await intakeBulk(org.admin, { productId: standP, homeLocationId: mainRack, quantity: 4 });
    const [k] = await sql`INSERT INTO kits (organisation_id, name) VALUES (${org.orgId}, 'Small PA System') RETURNING id`;
    kitId = k.id;
    await sql`INSERT INTO kit_components (kit_id, product_id, quantity) VALUES
      (${kitId}, ${speaker}, 2), (${kitId}, ${standP}, 2), (${kitId}, ${mic}, 2), (${kitId}, ${xlr}, 4)`;
  });

  it("applying a kit adds its components; twice doubles them without creating stock", async () => {
    const e = await makeEventAt(org.admin, "2027-06-01T09:00Z", "2027-06-01T17:00Z", { siteId: balerno });
    await applyKit(org.admin, { eventId: e, kitId, times: 1 });
    await applyKit(org.admin, { eventId: e, kitId, times: 1 });
    await addRequirement(org.admin, { eventId: e, productId: xlr, quantity: 4 });
    const status = await requirementStatus(sql, org.admin, e);
    const by = Object.fromEntries(status.map((s) => [s.productId, s]));
    expect(by[speaker].required).toBe(4);
    expect(by[standP].required).toBe(4);
    expect(by[xlr].required).toBe(12); // test 3: 4 + 4 + 4 combined
    expect(by[xlr].sources).toHaveLength(3);
    const [{ assets }] = await sql`SELECT count(*)::int AS assets FROM assets WHERE product_id = ${speaker}`;
    expect(assets).toBe(4); // no phantom inventory

    // Test 6: shortage. Balerno has 8 XLR, Livingston 6; mics: need 4, have 3.
    const res = await confirmEvent(org.admin, e);
    expect(res.confirmed).toBe(false);
    const after = Object.fromEntries((await requirementStatus(sql, org.admin, e)).map((s) => [s.productId, s]));
    expect(after[xlr].allocated).toBe(8);
    expect(after[xlr].shortage).toBe(4);
    expect(after[mic].allocated).toBe(3);
    expect(after[mic].shortage).toBe(1);
    const [{ status: evStatus }] = await sql`SELECT status FROM events WHERE id = ${e}`;
    expect(evStatus).toBe("draft"); // not falsely confirmed

    // Alternative location is visible
    const pools = await poolAvailability(sql, org.admin, xlr, { start: new Date("2027-06-01T09:00Z"), end: new Date("2027-06-01T17:00Z") });
    expect(pools.find((p) => p.poolLocationId === techStore)!.free).toBe(6);

    // Explicit cross-site reservation resolves XLR shortage
    await reserveBulk(org.admin, { eventId: e, productId: xlr, poolLocationId: techStore, quantity: 4 });
    // Confirm with acknowledged mic shortage requires authority
    await expect(confirmEvent(org.admin, e, { acknowledgeShortages: "Borrowing a mic", canOverride: false })).rejects.toThrow(/authorised/);
    const ok = await confirmEvent(org.admin, e, { acknowledgeShortages: "Borrowing a mic", canOverride: true });
    expect(ok.confirmed).toBe(true);
    expect(ok.shortages.map((s) => s.productId)).toEqual([mic]);
  });

  it("nested kits cannot form a loop", async () => {
    const [a] = await sql`INSERT INTO kits (organisation_id, name) VALUES (${org.orgId}, 'Loop A') RETURNING id`;
    const [b] = await sql`INSERT INTO kits (organisation_id, name) VALUES (${org.orgId}, 'Loop B') RETURNING id`;
    await sql`INSERT INTO kit_components (kit_id, child_kit_id, quantity) VALUES (${a.id}, ${b.id}, 1)`;
    await expect(sql`INSERT INTO kit_components (kit_id, child_kit_id, quantity) VALUES (${b.id}, ${a.id}, 1)`).rejects.toThrow(/loop/);
  });

  it("Test 20/21: cancel releases unpicked reservations; duplicate copies requirements only", async () => {
    const e = await makeEventAt(org.admin, "2027-07-01T09:00Z", "2027-07-01T17:00Z", { siteId: balerno });
    await applyKit(org.admin, { eventId: e, kitId, times: 1 });
    await confirmEvent(org.admin, e, { acknowledgeShortages: "ok", canOverride: true });
    const [{ n: before }] = await sql`SELECT count(*)::int AS n FROM allocations WHERE event_id = ${e} AND status <> 'released'`;
    expect(before).toBeGreaterThan(0);

    const dup = await duplicateEvent(org.admin, e, {
      prepStart: new Date("2027-07-08T09:00Z"), startAt: new Date("2027-07-08T09:00Z"),
      endAt: new Date("2027-07-08T17:00Z"), returnDue: new Date("2027-07-08T17:00Z"),
    });
    const [{ n: dupAllocs }] = await sql`SELECT count(*)::int AS n FROM allocations WHERE event_id = ${dup}`;
    const [{ n: dupReqs }] = await sql`SELECT count(*)::int AS n FROM event_requirements WHERE event_id = ${dup}`;
    const [{ n: srcReqs }] = await sql`SELECT count(*)::int AS n FROM event_requirements WHERE event_id = ${e}`;
    const [{ status: dupStatus }] = await sql`SELECT status FROM events WHERE id = ${dup}`;
    expect(dupAllocs).toBe(0);
    expect(dupReqs).toBe(srcReqs);
    expect(dupStatus).toBe("draft");

    const r = await cancelEvent(org.admin, e, "Weather");
    expect(r.released).toBe(before);
    expect(r.outstanding).toBe(0);
  });

  it("a released allocation frees capacity", async () => {
    const e = await makeEventAt(org.admin, "2027-08-01T09:00Z", "2027-08-01T17:00Z");
    const id = await reserveBulk(org.admin, { eventId: e, productId: standP, poolLocationId: mainRack, quantity: 4 });
    const e2 = await makeEventAt(org.admin, "2027-08-01T10:00Z", "2027-08-01T12:00Z");
    await expect(reserveBulk(org.admin, { eventId: e2, productId: standP, poolLocationId: mainRack, quantity: 1 })).rejects.toThrow();
    await releaseAllocation(org.admin, id);
    await expect(reserveBulk(org.admin, { eventId: e2, productId: standP, poolLocationId: mainRack, quantity: 1 })).resolves.toBeTruthy();
  });
});
