import { beforeAll, describe, expect, it } from "vitest";
import { sql } from "@/server/db";
import { intakeAsset, intakeBulk } from "@/server/services/inventory";
import { poolAvailability } from "@/server/services/reservations";
import { cancelTransfer, dispatchTransfer, planTransfer, putAwayTransfer, receiveTransfer } from "@/server/services/transfers";
import { makeLocation, makeOrg, makeProduct } from "./helpers";

let org: Awaited<ReturnType<typeof makeOrg>>;
let siteA: string, shelfA: string, siteB: string, shelfB: string, cable: string, amp: string, ampProduct: string;
const window = { start: new Date("2027-10-01T00:00Z"), end: new Date("2027-10-02T00:00Z") };

beforeAll(async () => {
  org = await makeOrg();
  siteA = await makeLocation(org.orgId, "Site A", "site");
  shelfA = await makeLocation(org.orgId, "Shelf A", "shelf", siteA);
  siteB = await makeLocation(org.orgId, "Site B", "site");
  shelfB = await makeLocation(org.orgId, "Shelf B", "shelf", siteB);
  cable = await makeProduct(org.orgId, "Cable", "bulk");
  ampProduct = await makeProduct(org.orgId, "Amp", "serialised");
  await intakeBulk(org.admin, { productId: cable, homeLocationId: shelfA, quantity: 10 });
  amp = await intakeAsset(org.admin, { productId: ampProduct, assetCode: "AMP-T1", homeLocationId: shelfA });
});

const balances = async () => (await sql<{ home_location_id: string; current_location_id: string | null; state: string; quantity: number }[]>`
  SELECT home_location_id, current_location_id, state, quantity::float8 AS quantity FROM stock_balances WHERE product_id = ${cable} ORDER BY state, quantity`);
const capacity = async (productId: string) => (await poolAvailability(sql, org.admin, productId, window)).map((p) => [p.poolLocationId, Number(p.capacity)]);

describe("Test 22: transfers", () => {
  it("moves bulk stock temporarily: never counted at both ends, home unchanged", async () => {
    await expect(planTransfer(org.admin, { productId: cable, homeLocationId: shelfA, quantity: 11, toLocationId: shelfB })).rejects.toThrow(/Only 10/);
    const t = await planTransfer(org.admin, { productId: cable, homeLocationId: shelfA, quantity: 4, toLocationId: shelfB, expectedArrival: "2027-01-05" });
    expect(t.reference).toMatch(/^TR-\d{5}$/);
    await expect(receiveTransfer(org.admin, { transferId: t.id })).rejects.toThrow(/planned/);
    await dispatchTransfer(org.admin, { transferId: t.id, idempotencyKey: "tr-d" });
    expect((await dispatchTransfer(org.admin, { transferId: t.id, idempotencyKey: "tr-d" })).duplicate).toBe(true);
    const mid = await balances();
    expect(mid).toHaveLength(2);
    expect(mid).toContainEqual({ home_location_id: shelfA, current_location_id: null, state: "in_transit", quantity: 4 });
    expect(mid).toContainEqual({ home_location_id: shelfA, current_location_id: shelfA, state: "stored", quantity: 6 });
    expect(await capacity(cable)).toEqual([[shelfA, 10]]); // one pool, counted once
    await receiveTransfer(org.admin, { transferId: t.id });
    await putAwayTransfer(org.admin, { transferId: t.id });
    const stored = (await balances()).filter((b) => b.state === "stored");
    expect(stored).toContainEqual({ home_location_id: shelfA, current_location_id: shelfB, state: "stored", quantity: 4 });
    const [row] = await sql`SELECT status, dispatched_at, received_at, put_away_at FROM transfers WHERE id = ${t.id}`;
    expect(row.status).toBe("put_away");
    expect(row.dispatched_at && row.received_at && row.put_away_at).toBeTruthy();
    const moves = await sql`SELECT movement_type FROM inventory_movements WHERE transfer_id = ${t.id} ORDER BY occurred_at, created_at`;
    expect(moves.map((m) => m.movement_type)).toEqual(["transfer_dispatch", "transfer_receive", "put_away"]);
  });

  it("a permanent transfer changes the home location at put-away", async () => {
    const t = await planTransfer(org.admin, { productId: cable, homeLocationId: shelfA, quantity: 2, toLocationId: shelfB, permanent: true });
    await dispatchTransfer(org.admin, { transferId: t.id });
    await receiveTransfer(org.admin, { transferId: t.id });
    await putAwayTransfer(org.admin, { transferId: t.id });
    expect(await balances()).toContainEqual({ home_location_id: shelfB, current_location_id: shelfB, state: "stored", quantity: 2 });
    expect(Object.fromEntries(await capacity(cable))).toEqual({ [shelfA]: 8, [shelfB]: 2 });
    const total = (await balances()).reduce((s, b) => s + b.quantity, 0);
    expect(total).toBe(10);
  });

  it("moves an asset, blocks a second transfer of it, and allows cancelling before dispatch only", async () => {
    const t = await planTransfer(org.admin, { productId: ampProduct, assetId: amp, toLocationId: shelfB, permanent: true });
    await expect(planTransfer(org.admin, { productId: ampProduct, assetId: amp, toLocationId: siteB })).rejects.toThrow(/already on transfer/);
    await dispatchTransfer(org.admin, { transferId: t.id });
    let [a] = await sql`SELECT state, current_location_id, home_location_id FROM assets WHERE id = ${amp}`;
    expect(a).toMatchObject({ state: "in_transit", current_location_id: null, home_location_id: shelfA });
    await expect(cancelTransfer(org.admin, { transferId: t.id, reason: "x" })).rejects.toThrow(/in transit/);
    await receiveTransfer(org.admin, { transferId: t.id });
    await putAwayTransfer(org.admin, { transferId: t.id });
    [a] = await sql`SELECT state, current_location_id, home_location_id FROM assets WHERE id = ${amp}`;
    expect(a).toMatchObject({ state: "stored", current_location_id: shelfB, home_location_id: shelfB });

    const t2 = await planTransfer(org.admin, { productId: ampProduct, assetId: amp, toLocationId: shelfA });
    await cancelTransfer(org.admin, { transferId: t2.id, reason: "Not needed" });
    expect((await sql`SELECT status FROM transfers WHERE id = ${t2.id}`)[0].status).toBe("cancelled");
    expect((await sql`SELECT state FROM assets WHERE id = ${amp}`)[0].state).toBe("stored");
  });
});
