import { beforeAll, describe, expect, it } from "vitest";
import { sql } from "@/server/db";
import { addRequirement, confirmEvent } from "@/server/services/events";
import { intakeAsset, intakeBulk } from "@/server/services/inventory";
import { dispatch } from "@/server/services/operations";
import { scanForEvent } from "@/server/services/scan-ops";
import { makeEventAt, makeLocation, makeOrg, makeProduct } from "./helpers";

let org: Awaited<ReturnType<typeof makeOrg>>;
let site: string, shelf: string, cables: string, mics: string, cableCode: string;

beforeAll(async () => {
  org = await makeOrg();
  site = await makeLocation(org.orgId, "Main site", "site");
  shelf = await makeLocation(org.orgId, "Shelf 1", "shelf", site);
  cables = await makeProduct(org.orgId, "XLR cable", "bulk");
  mics = await makeProduct(org.orgId, "Radio mic", "serialised");
  cableCode = (await sql`SELECT code FROM products WHERE id = ${cables}`)[0].code;
  await intakeBulk(org.admin, { productId: cables, homeLocationId: shelf, quantity: 20 });
  await intakeAsset(org.admin, { productId: mics, assetCode: "MIC-01", homeLocationId: shelf });
  await intakeAsset(org.admin, { productId: mics, assetCode: "MIC-02", homeLocationId: shelf });
});

const lines = (ev: string) => sql`SELECT a.id, a.product_id, a.asset_id, a.qty_picked::float AS picked, a.qty_dispatched::float AS sent, a.qty_returned::float AS back, a.qty_put_away::float AS away
  FROM allocations a WHERE event_id = ${ev} AND status <> 'released' ORDER BY a.created_at`;
const scan = (ev: string, code: string, mode: "pick" | "return", key = crypto.randomUUID()) => scanForEvent(org.admin, { eventId: ev, code, mode, idempotencyKey: key });

describe("scanning on an event", () => {
  let ev: string;
  beforeAll(async () => {
    ev = await makeEventAt(org.admin, "2027-03-01T09:00Z", "2027-03-01T17:00Z", { siteId: site });
    await addRequirement(org.admin, { eventId: ev, productId: cables, quantity: 8 });
    await addRequirement(org.admin, { eventId: ev, productId: mics, quantity: 1 });
    await confirmEvent(org.admin, ev);
  });

  it("a box label picks everything of that kind still to pick, and never sends it out", async () => {
    const r = await scan(ev, `https://kit.example/scan?c=${encodeURIComponent(cableCode)}`, "pick");
    expect(r.message).toMatch(/Picked 8 × XLR cable/);
    const l = (await lines(ev)).find((x) => x.product_id === cables)!;
    expect([l.picked, l.sent]).toEqual([8, 0]);
    await expect(scan(ev, cableCode, "pick")).rejects.toThrow(/already picked/);
  });

  it("a tag picks that item; scanning it again changes nothing", async () => {
    const reserved = (await lines(ev)).find((x) => x.product_id === mics)!;
    const tag = (await sql`SELECT asset_code FROM assets WHERE id = ${reserved.asset_id}`)[0].asset_code;
    const other = tag === "MIC-01" ? "MIC-02" : "MIC-01";
    await expect(scan(ev, other, "pick")).rejects.toThrow(/isn't on this event's kit list/);
    const r = await scan(ev, tag, "pick", "same-key");
    expect(r.message).toMatch(new RegExp(`Picked Radio mic ${tag}`));
    await expect(scan(ev, tag, "pick", "same-key")).rejects.toThrow(/already picked/);
    expect((await lines(ev)).find((x) => x.product_id === mics)!.picked).toBe(1);
  });

  it("refuses location labels and unknown codes, and returns only what was sent out", async () => {
    await expect(scan(ev, `LOC:${shelf}`, "pick")).rejects.toThrow(/label for .*Shelf 1/);
    await expect(scan(ev, "NOPE-999", "pick")).rejects.toThrow(/Nothing has the code/);
    await expect(scan(ev, cableCode, "return")).rejects.toThrow(/hasn't been sent out/);
    for (const l of await lines(ev)) await dispatch(org.admin, { allocationId: l.id });
    const r = await scan(ev, cableCode, "return");
    expect(r.message).toMatch(/8 × XLR cable back on the shelf/);
    const l = (await lines(ev)).find((x) => x.product_id === cables)!;
    expect([l.back, l.away]).toEqual([8, 8]);
    await expect(scan(ev, cableCode, "return")).rejects.toThrow(/already back/);
  });

  it("only works on the scanner's own organisation's events", async () => {
    const other = await makeOrg();
    await expect(scanForEvent(other.admin, { eventId: ev, code: cableCode, mode: "pick", idempotencyKey: "x" })).rejects.toThrow();
  });
});
