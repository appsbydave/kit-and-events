import { beforeAll, describe, expect, it } from "vitest";
import { sql } from "@/server/db";
import { eventBuiltIn, setSiteBuiltIn } from "@/server/services/built-in";
import { addRequirement, applyKit, confirmEvent, duplicateEvent, removeRequirement, setEventVenue } from "@/server/services/events";
import { homeJobs } from "@/server/services/home";
import { intakeBulk } from "@/server/services/inventory";
import { addKitComponent, createKit, kitBuildability } from "@/server/services/kits";
import { poolAvailability, requirementStatus, reserveAsset, reserveBulk } from "@/server/services/reservations";
import { makeEventAt, makeLocation, makeOrg, makeProduct } from "./helpers";

let org: Awaited<ReturnType<typeof makeOrg>>;
let hall: string, ceiling: string, cupboard: string, van: string, speaker: string, projector: string, mic: string, kit: string;
let day = 1;
const nextEvent = (opts = {}) => {
  const d = `2028-03-${String(day++).padStart(2, "0")}`;
  return makeEventAt(org.admin, `${d}T09:00Z`, `${d}T17:00Z`, opts);
};
const line = async (ev: string, p: string) => (await requirementStatus(sql, org.admin, ev)).find((s) => s.productId === p);
const event = async (id: string) => (await sql`SELECT site_id, venue_site_id FROM events WHERE id = ${id}`)[0];

beforeAll(async () => {
  org = await makeOrg();
  hall = await makeLocation(org.orgId, "Hall", "site");
  ceiling = await makeLocation(org.orgId, "Ceiling", "area", hall);
  cupboard = await makeLocation(org.orgId, "Cupboard", "cupboard", hall);
  van = await makeLocation(org.orgId, "Van", "site");
  speaker = await makeProduct(org.orgId, "Speaker", "bulk");
  projector = await makeProduct(org.orgId, "Projector", "serialised");
  mic = await makeProduct(org.orgId, "Mic", "bulk");
  await intakeBulk(org.admin, { productId: speaker, homeLocationId: ceiling, quantity: 4 });
  await intakeBulk(org.admin, { productId: speaker, homeLocationId: cupboard, quantity: 2 });
  await intakeBulk(org.admin, { productId: mic, homeLocationId: van, quantity: 3 });
  await intakeBulk(org.admin, { productId: mic, homeLocationId: cupboard, quantity: 10 });
  await sql`INSERT INTO assets (organisation_id, product_id, asset_code, home_location_id, current_location_id, state)
            VALUES (${org.orgId}, ${projector}, 'PROJ-1', ${ceiling}, ${ceiling}, 'stored')`;
  await setSiteBuiltIn(org.admin, hall, [{ productId: speaker, locationId: ceiling }, { productId: projector, locationId: ceiling }]);
  kit = await createKit(org.admin, { name: "Van kit", code: null, description: null, handlingInstructions: null, isStandard: true, venueSiteId: hall, sourceSiteId: van });
  await addKitComponent(org.admin, { kitId: kit, productId: mic, quantity: 3 });
});

describe("Built-in kit", () => {
  it("is included once the venue is known, and only there", async () => {
    const ev = await nextEvent();
    expect(await eventBuiltIn(sql, org.admin, ev)).toEqual([]);
    await setEventVenue(org.admin, ev, hall);
    expect((await eventBuiltIn(sql, org.admin, ev)).map((x) => [x.name, x.quantity])).toEqual([["Projector", 1], ["Speaker", 4]]);
    await expect(setEventVenue(org.admin, ev, ceiling)).rejects.toThrow(/not found/);
  });

  it("covers what is needed first, then reserves only the rest", async () => {
    const ev = await nextEvent({ siteId: hall });
    await setEventVenue(org.admin, ev, hall);
    await addRequirement(org.admin, { eventId: ev, productId: projector, quantity: 1 });
    await addRequirement(org.admin, { eventId: ev, productId: speaker, quantity: 5 });
    expect(await line(ev, speaker)).toMatchObject({ builtIn: 4, allocated: 0, shortage: 1 });
    expect((await confirmEvent(org.admin, ev)).confirmed).toBe(true);
    expect(await line(ev, projector)).toMatchObject({ builtIn: 1, allocated: 0, shortage: 0 });
    const allocs = await sql`SELECT pool_location_id, quantity FROM allocations WHERE event_id = ${ev}`;
    expect(allocs.map((a) => [a.pool_location_id, Number(a.quantity)])).toEqual([[cupboard, 1]]);
  });

  it("is never reserved for, or offered to, an event elsewhere", async () => {
    const ev = await nextEvent();
    await addRequirement(org.admin, { eventId: ev, productId: speaker, quantity: 3 });
    expect((await confirmEvent(org.admin, ev)).confirmed).toBe(false);
    expect(await line(ev, speaker)).toMatchObject({ builtIn: 0, allocated: 2, shortage: 1 });
    await expect(reserveBulk(org.admin, { eventId: ev, productId: speaker, poolLocationId: ceiling, quantity: 1 })).rejects.toThrow(/built in/);
    const [a] = await sql`SELECT id FROM assets WHERE product_id = ${projector}`;
    await expect(reserveAsset(org.admin, { eventId: ev, assetId: a.id })).rejects.toThrow(/built in/);
    const period = { start: new Date("2028-06-01T09:00Z"), end: new Date("2028-06-01T10:00Z") };
    expect((await poolAvailability(sql, org.admin, speaker, period)).find((p) => p.poolLocationId === ceiling)?.builtIn).toBe(true);
    const k = await createKit(org.admin, { name: "Speakers", code: null, description: null, handlingInstructions: null });
    await addKitComponent(org.admin, { kitId: k, productId: speaker, quantity: 1 });
    expect((await kitBuildability(sql, org.admin, k, period)).overall).toBe(2);
  });

  it("shows broken kit as unavailable instead of counting on it", async () => {
    const ev = await nextEvent();
    await setEventVenue(org.admin, ev, hall);
    await addRequirement(org.admin, { eventId: ev, productId: projector, quantity: 1 });
    await sql`UPDATE assets SET state = 'quarantined' WHERE product_id = ${projector}`;
    expect((await eventBuiltIn(sql, org.admin, ev)).find((x) => x.productId === projector)).toMatchObject({ quantity: 0, unavailable: 1 });
    expect(await line(ev, projector)).toMatchObject({ builtIn: 0, shortage: 1 });
    await sql`UPDATE assets SET state = 'stored' WHERE product_id = ${projector}`;
  });

  it("does not count kit twice if it was reserved before being marked", async () => {
    const other = await makeOrg();
    const site = await makeLocation(other.orgId, "Chapel", "site");
    const p = await makeProduct(other.orgId, "Amp", "bulk");
    await intakeBulk(other.admin, { productId: p, homeLocationId: site, quantity: 2 });
    const ev = await makeEventAt(other.admin, "2028-05-01T09:00Z", "2028-05-01T10:00Z");
    await addRequirement(other.admin, { eventId: ev, productId: p, quantity: 3 });
    await reserveBulk(other.admin, { eventId: ev, productId: p, poolLocationId: site, quantity: 2 });
    await setSiteBuiltIn(other.admin, site, [{ productId: p, locationId: site }]);
    await setEventVenue(other.admin, ev, site);
    expect((await requirementStatus(sql, other.admin, ev))[0]).toMatchObject({ allocated: 2, builtIn: 0, shortage: 1 });
    // Another organisation can't touch this venue.
    await expect(setSiteBuiltIn(org.admin, site, [])).rejects.toThrow(/not found/);
  });

  it("refuses kit that isn't kept at the venue, and unmarks what is left out", async () => {
    await expect(setSiteBuiltIn(org.admin, van, [{ productId: speaker, locationId: ceiling }])).rejects.toThrow(/no longer kept/);
    expect(await setSiteBuiltIn(org.admin, hall, [{ productId: speaker, locationId: ceiling }])).toMatchObject({ added: 0, removed: 1 });
    expect(await setSiteBuiltIn(org.admin, hall, [{ productId: speaker, locationId: ceiling }, { productId: projector, locationId: ceiling }])).toMatchObject({ added: 1, removed: 0 });
  });

  it("does not make Home ask for kit that is already there", async () => {
    const soon = new Date(Date.now() + 3 * 86_400_000);
    const ev = await makeEventAt(org.admin, soon.toISOString(), new Date(soon.getTime() + 3_600_000).toISOString());
    await setEventVenue(org.admin, ev, hall);
    await addRequirement(org.admin, { eventId: ev, productId: projector, quantity: 1 });
    const job = (await homeJobs(org.orgId, () => true)).find((j) => j.kind === "kit_list" && j.href.includes(ev));
    expect(job?.detail).toBe("Not confirmed yet");
  });
});

describe("Standard kits", () => {
  it("fill in the venue and where kit comes from, then reserve from there", async () => {
    const ev = await nextEvent();
    await applyKit(org.admin, { eventId: ev, kitId: kit, times: 1 });
    expect(await event(ev)).toEqual({ site_id: van, venue_site_id: hall });
    expect((await confirmEvent(org.admin, ev)).confirmed).toBe(true);
    const allocs = await sql`SELECT pool_location_id, quantity FROM allocations WHERE event_id = ${ev}`;
    expect(allocs.map((a) => [a.pool_location_id, Number(a.quantity)])).toEqual([[van, 3]]);
    // A copy of the event keeps its venue.
    const copy = await duplicateEvent(org.admin, ev, {
      prepStart: new Date("2028-07-01T09:00Z"), startAt: new Date("2028-07-01T09:00Z"), endAt: new Date("2028-07-01T10:00Z"), returnDue: new Date("2028-07-01T10:00Z"),
    });
    expect(await event(copy)).toEqual({ site_id: van, venue_site_id: hall });
  });

  it("never move an event, and only change where kit comes from on an empty list", async () => {
    const ev = await nextEvent({ siteId: hall });
    await setEventVenue(org.admin, ev, van);
    await addRequirement(org.admin, { eventId: ev, productId: speaker, quantity: 1 });
    await applyKit(org.admin, { eventId: ev, kitId: kit, times: 1 });
    expect(await event(ev)).toEqual({ site_id: hall, venue_site_id: van });
  });

  it("use kit kept at the venue as well as where the kit comes from", async () => {
    const ev = await nextEvent({ siteId: van });
    await setEventVenue(org.admin, ev, hall);
    await addRequirement(org.admin, { eventId: ev, productId: mic, quantity: 5 });
    expect((await confirmEvent(org.admin, ev)).confirmed).toBe(true);
    const allocs = await sql`SELECT pool_location_id, quantity FROM allocations WHERE event_id = ${ev} ORDER BY quantity`;
    expect(allocs.map((a) => [a.pool_location_id, Number(a.quantity)])).toEqual([[cupboard, 2], [van, 3]]);
  });

  it("come off in one go, letting go of only their own reservations", async () => {
    const ev = await nextEvent({ siteId: van });
    await setEventVenue(org.admin, ev, hall);
    await addRequirement(org.admin, { eventId: ev, productId: mic, quantity: 2 });
    const app = await applyKit(org.admin, { eventId: ev, kitId: kit, times: 1 });
    await confirmEvent(org.admin, ev);
    expect(await line(ev, mic)).toMatchObject({ required: 5, allocated: 5 });
    await removeRequirement(org.admin, { eventId: ev, applicationId: app });
    expect(await line(ev, mic)).toMatchObject({ required: 2, allocated: 2, shortage: 0 });
  });

  it("refuse to add nothing", async () => {
    const empty = await createKit(org.admin, { name: "Empty", code: null, description: null, handlingInstructions: null });
    await expect(applyKit(org.admin, { eventId: await nextEvent(), kitId: empty, times: 1 })).rejects.toThrow(/empty/);
  });
});
