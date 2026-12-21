import { beforeAll, describe, expect, it } from "vitest";
import { sql } from "@/server/db";
import { addRequirement, confirmEvent } from "@/server/services/events";
import { intakeAsset } from "@/server/services/inventory";
import { dispatch, pick, putAway, receiveReturn } from "@/server/services/operations";
import { extractCode, labelUrl, resolveCode } from "@/server/services/scan";
import { makeEventAt, makeLocation, makeOrg, makeProduct } from "./helpers";

let org: Awaited<ReturnType<typeof makeOrg>>;
let other: Awaited<ReturnType<typeof makeOrg>>;
let site: string, shelf: string, goodsIn: string, speaker: string, asset: string;

beforeAll(async () => {
  org = await makeOrg();
  other = await makeOrg();
  site = await makeLocation(org.orgId, "Main site", "site");
  shelf = await makeLocation(org.orgId, "Shelf A", "shelf", site);
  goodsIn = await makeLocation(org.orgId, "Goods in", "receiving_area", site);
  await sql`UPDATE locations SET code = 'SH-A' WHERE id = ${shelf}`;
  speaker = await makeProduct(org.orgId, "Speaker", "serialised");
  asset = await intakeAsset(org.admin, { productId: speaker, assetCode: "SPK-77", barcode: "990077", homeLocationId: shelf });
});

describe("Scanning", () => {
  it("reads codes from label URLs and raw scanner input", () => {
    expect(extractCode(labelUrl("https://kit.example/", "SPK-77"))).toBe("SPK-77");
    expect(extractCode("  LOC:SH-A \n")).toBe("LOC:SH-A");
  });

  it("finds assets by tag, barcode or label URL; locations; equipment; and reports unknown codes", async () => {
    expect(await resolveCode(org.admin, "spk-77")).toMatchObject({ type: "asset", assetId: asset, homeId: shelf, state: "stored", awaitingPutAway: false });
    expect(await resolveCode(org.admin, "990077")).toMatchObject({ type: "asset", assetId: asset });
    expect(await resolveCode(org.admin, labelUrl("https://x", "LOC:SH-A"))).toMatchObject({ type: "location", locationId: shelf });
    expect(await resolveCode(org.admin, `LOC:${goodsIn}`)).toMatchObject({ type: "location", locationId: goodsIn });
    const [p] = await sql`SELECT code FROM products WHERE id = ${speaker}`;
    expect(await resolveCode(org.admin, p.code)).toMatchObject({ type: "product", productId: speaker });
    expect(await resolveCode(org.admin, "NOPE-1")).toMatchObject({ type: "unknown" });
  });

  it("never reveals another organisation's equipment", async () => {
    expect(await resolveCode(other.admin, "SPK-77")).toMatchObject({ type: "unknown" });
    expect(await resolveCode(other.admin, `LOC:${shelf}`)).toMatchObject({ type: "unknown" });
  });

  it("identifies the event line for an asset awaiting put-away, so scanning shelf then item can put it away", async () => {
    const ev = await makeEventAt(org.admin, "2027-09-01T09:00Z", "2027-09-01T17:00Z", { siteId: site });
    await addRequirement(org.admin, { eventId: ev, productId: speaker, quantity: 1 });
    await confirmEvent(org.admin, ev);
    const [a] = await sql`SELECT id FROM allocations WHERE event_id = ${ev} AND status <> 'released'`;
    await pick(org.admin, { allocationId: a.id });
    await dispatch(org.admin, { allocationId: a.id });
    await receiveReturn(org.admin, { allocationId: a.id, toLocationId: goodsIn });
    const r = await resolveCode(org.admin, "SPK-77");
    expect(r).toMatchObject({ type: "asset", awaitingPutAway: true, allocationId: a.id, eventId: ev, currentId: goodsIn });
    await putAway(org.admin, { allocationId: a.id, toLocationId: shelf, idempotencyKey: "scan-pa" });
    expect(await resolveCode(org.admin, "SPK-77")).toMatchObject({ state: "stored", currentId: shelf, awaitingPutAway: false });
  });
});
