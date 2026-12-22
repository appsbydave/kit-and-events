import { beforeAll, describe, expect, it } from "vitest";
import { sql } from "@/server/db";
import { addRequirement, confirmEvent, removeRequirement, setRequirementQuantity } from "@/server/services/events";
import { intakeBulk } from "@/server/services/inventory";
import { setAccessory } from "@/server/services/kits";
import { requirementStatus } from "@/server/services/reservations";
import { makeEventAt, makeLocation, makeOrg, makeProduct } from "./helpers";

let org: Awaited<ReturnType<typeof makeOrg>>;
let site: string, stand: string, mic: string, clip: string;
let day = 1;
const nextEvent = () => { const d = `2028-09-${String(day++).padStart(2, "0")}`; return makeEventAt(org.admin, `${d}T09:00Z`, `${d}T17:00Z`, { siteId: site }); };
const line = async (ev: string, p: string) => (await requirementStatus(sql, org.admin, ev)).find((s) => s.productId === p);
const set = (eventId: string, requirementId: string, quantity: number) => setRequirementQuantity(org.admin, { eventId, requirementId, quantity });

beforeAll(async () => {
  org = await makeOrg();
  site = await makeLocation(org.orgId, "Hall", "site");
  stand = await makeProduct(org.orgId, "Mic stand", "bulk");
  mic = await makeProduct(org.orgId, "Mic", "bulk");
  clip = await makeProduct(org.orgId, "Mic clip", "bulk");
  for (const [p, q] of [[stand, 6], [mic, 6], [clip, 20]] as const) await intakeBulk(org.admin, { productId: p, homeLocationId: site, quantity: q });
});

describe("Changing a line's quantity", () => {
  it("before anything is reserved, only changes the number", async () => {
    const ev = await nextEvent();
    const r = await addRequirement(org.admin, { eventId: ev, productId: stand, quantity: 6 });
    await set(ev, r, 3);
    await set(ev, r, 4);
    expect(await line(ev, stand)).toMatchObject({ required: 4, allocated: 0 });
  });

  it("frees reservations going down and reserves again going up", async () => {
    const ev = await nextEvent();
    const r = await addRequirement(org.admin, { eventId: ev, productId: stand, quantity: 6 });
    await confirmEvent(org.admin, ev);
    expect(await set(ev, r, 3)).toEqual({ short: 0, spare: 0 });
    expect(await line(ev, stand)).toMatchObject({ required: 3, allocated: 3 });
    await set(ev, r, 5);
    expect(await line(ev, stand)).toMatchObject({ required: 5, allocated: 5, shortage: 0 });
    expect(await set(ev, r, 8)).toEqual({ short: 2, spare: 0 });
    await removeRequirement(org.admin, { eventId: ev, requirementId: r });
    expect(await line(ev, stand)).toBeUndefined();
  });

  it("never lets go of picked kit, and says how much is spare", async () => {
    const ev = await nextEvent();
    const r = await addRequirement(org.admin, { eventId: ev, productId: stand, quantity: 6 });
    await confirmEvent(org.admin, ev);
    await sql`UPDATE allocations SET qty_picked = 4 WHERE event_id = ${ev}`;
    expect(await set(ev, r, 3)).toEqual({ short: 0, spare: 1 });
    expect(await line(ev, stand)).toMatchObject({ required: 3, allocated: 4 });
  });

  it("keeps 'always add' accessories in proportion", async () => {
    await setAccessory(org.admin, { productId: mic, accessoryId: clip, quantity: 2, mode: "auto" });
    const ev = await nextEvent();
    const r = await addRequirement(org.admin, { eventId: ev, productId: mic, quantity: 6 });
    await confirmEvent(org.admin, ev);
    await set(ev, r, 3);
    expect(await line(ev, clip)).toMatchObject({ required: 6, allocated: 6 });
  });

  it("refuses zero, part units, and another organisation's event", async () => {
    const ev = await nextEvent();
    const r = await addRequirement(org.admin, { eventId: ev, productId: stand, quantity: 2 });
    await expect(set(ev, r, 0)).rejects.toThrow(/greater than zero/);
    await expect(set(ev, r, 1.5)).rejects.toThrow(/whole/);
    const other = await makeOrg();
    await expect(setRequirementQuantity(other.admin, { eventId: ev, requirementId: r, quantity: 1 })).rejects.toThrow(/not found/);
  });
});
