import { beforeAll, describe, expect, it } from "vitest";
import { sql } from "@/server/db";
import { ROLE_PERMISSIONS, type Permission } from "@/server/permissions";
import { addRequirement, cancelEvent, confirmEvent, duplicateEvent } from "@/server/services/events";
import { addExtra, eventExtras, moveExtra, removeExtra, updateExtra, type ExtraStep } from "@/server/services/extras";
import { exportRows } from "@/server/services/exports";
import { homeJobs } from "@/server/services/home";
import { intakeBulk } from "@/server/services/inventory";
import { closeEvent, dispatch, pick, receiveReturn, reconciliation } from "@/server/services/operations";
import { runReport } from "@/server/services/reports";
import { makeEventAt, makeLocation, makeOrg, makeProduct } from "./helpers";

let org: Awaited<ReturnType<typeof makeOrg>>;
let site: string, vestry: string, xlr: string;
let day = 1;
const nextEvent = () => { const d = `2029-03-${String(day++).padStart(2, "0")}`; return makeEventAt(org.admin, `${d}T09:00Z`, `${d}T17:00Z`, { siteId: site }); };
const add = (eventId: string, name: string, quantity = 1, place: string | null = null) => addExtra(org.admin, { eventId, name, quantity, place });
const step = (eventId: string, extraId: string, s: ExtraStep, note?: string) => moveExtra(org.admin, { eventId, extraId, step: s, note });
const status = async (ev: string) => (await sql`SELECT status FROM events WHERE id = ${ev}`)[0].status;

beforeAll(async () => {
  org = await makeOrg();
  site = await makeLocation(org.orgId, "Ladycroft", "site");
  vestry = await makeLocation(org.orgId, "Vestry", "room", site);
  await makeLocation(org.orgId, "Loft", "room", site);
  await makeLocation(org.orgId, "Loft", "room", await makeLocation(org.orgId, "Wellness Centre", "site"));
  xlr = await makeProduct(org.orgId, "XLR", "bulk");
  await intakeBulk(org.admin, { productId: xlr, homeLocationId: vestry, quantity: 10 });
});

describe("One-off items on an event", () => {
  it("takes any place in words, and links it when it is clearly one of our locations", async () => {
    const ev = await nextEvent();
    await add(ev, "Flowers", 1, "Florist on the High Street");
    await add(ev, "Benches", 4, "vestry");
    await add(ev, "Rug", 1, "Loft");
    await add(ev, "Chairs", 6, "Ladycroft → Loft");
    await add(ev, "Box of gospels");
    const list = await eventExtras(sql, org.admin, ev);
    expect(list.map((x) => [x.name, x.quantity, x.place])).toEqual([
      ["Flowers", 1, "Florist on the High Street"], ["Benches", 4, "Ladycroft → Vestry"], ["Rug", 1, "Loft"], ["Chairs", 6, "Ladycroft → Loft"], ["Box of gospels", 1, null],
    ]);
    const linked = await sql`SELECT name FROM event_extras WHERE event_id = ${ev} AND location_id IS NOT NULL ORDER BY name`;
    expect(linked.map((r) => r.name)).toEqual(["Benches", "Chairs"]);
    expect((await sql`SELECT count(*)::int AS n FROM products WHERE organisation_id = ${org.orgId}`)[0].n).toBe(1);
  });

  it("can be changed or removed until it is picked", async () => {
    const ev = await nextEvent();
    const id = await add(ev, "Benches", 4);
    await updateExtra(org.admin, { eventId: ev, extraId: id, name: "Long benches", quantity: 3, place: "Vestry" });
    expect((await eventExtras(sql, org.admin, ev))[0]).toMatchObject({ name: "Long benches", quantity: 3, place: "Ladycroft → Vestry" });
    await step(ev, id, "pick");
    await expect(removeExtra(org.admin, { eventId: ev, extraId: id })).rejects.toThrow(/already picked/);
    await step(ev, id, "unpick");
    await removeExtra(org.admin, { eventId: ev, extraId: id });
    expect(await eventExtras(sql, org.admin, ev)).toEqual([]);
  });

  it("refuses blank names, part quantities, steps out of order and other organisations", async () => {
    const ev = await nextEvent();
    await expect(add(ev, "  ")).rejects.toThrow(/name/);
    await expect(add(ev, "Benches", 1.5)).rejects.toThrow(/whole/);
    const id = await add(ev, "Benches");
    await expect(step(ev, id, "send")).rejects.toThrow(/picked before/);
    await expect(step(ev, id, "back")).rejects.toThrow(/isn't out/);
    const other = await makeOrg();
    await expect(addExtra(other.admin, { eventId: ev, name: "X", quantity: 1 })).rejects.toThrow(/not found/);
    await expect(moveExtra(other.admin, { eventId: ev, extraId: id, step: "pick" })).rejects.toThrow(/not found/);
    expect(await eventExtras(sql, other.admin, ev)).toEqual([]);
  });

  it("counts with the kit: the event only moves on, and only closes, when both are dealt with", async () => {
    const ev = await nextEvent();
    await addRequirement(org.admin, { eventId: ev, productId: xlr, quantity: 2 });
    const benches = await add(ev, "Benches", 4, "Vestry");
    const flowers = await add(ev, "Flowers");
    await confirmEvent(org.admin, ev);
    const [{ id: allocationId }] = await sql<{ id: string }[]>`SELECT id FROM allocations WHERE event_id = ${ev}`;
    await pick(org.admin, { allocationId });
    expect(await status(ev)).toBe("preparing");
    await step(ev, benches, "pick");
    expect(await step(ev, benches, "pick")).toMatchObject({ duplicate: true });
    await step(ev, flowers, "pick");
    expect(await status(ev)).toBe("ready_for_dispatch");
    expect((await reconciliation(sql, org.admin, ev)).totals.pickedNotSent).toBe(7);
    await dispatch(org.admin, { allocationId });
    await step(ev, benches, "send");
    await step(ev, flowers, "send");
    await receiveReturn(org.admin, { allocationId, putAway: true });
    expect(await status(ev)).toBe("returning");
    await step(ev, flowers, "used");
    await expect(step(ev, benches, "missing")).rejects.toThrow(/last seen/);
    await step(ev, benches, "missing", "Left in the hall");
    expect(await status(ev)).toBe("reconciliation");
    await expect(closeEvent({ ...org.admin, canOverride: false }, { eventId: ev })).rejects.toThrow(/still out, missing/);
    await step(ev, benches, "back");
    expect((await reconciliation(sql, org.admin, ev)).clean).toBe(true);
    await closeEvent({ ...org.admin, canOverride: false }, { eventId: ev });
    await expect(step(ev, benches, "missing", "x")).rejects.toThrow(/closed/);
    const log = await sql`SELECT summary FROM audit_log WHERE entity_id = ${ev} AND action LIKE 'extra.%' ORDER BY occurred_at`;
    expect(log.map((l) => l.summary)).toContain("Marked missing: 4 × Benches (Left in the hall)");
  });

  it("copies the list, not the progress, to a duplicate, and says what is out when cancelled", async () => {
    const ev = await nextEvent();
    const id = await add(ev, "Benches", 4, "Vestry");
    await step(ev, id, "pick");
    const at = (h: number) => new Date(Date.UTC(2029, 4, 1, h));
    const copy = await duplicateEvent(org.admin, ev, { prepStart: at(8), startAt: at(9), endAt: at(10), returnDue: at(11) });
    expect((await eventExtras(sql, org.admin, copy))[0]).toMatchObject({ name: "Benches", quantity: 4, place: "Ladycroft → Vestry", status: "needed" });
    expect(await cancelEvent(org.admin, ev, "Rained off")).toMatchObject({ outstanding: 1 });
    await expect(step(ev, id, "send")).rejects.toThrow(/cancelled/);
    await step(ev, id, "unpick");
  });

  it("shows up in the Home jobs, overdue report and export on its own", async () => {
    const o = await makeOrg();
    const hours = (n: number) => new Date(Date.now() + n * 3600_000).toISOString();
    const ev = await makeEventAt(o.admin, hours(24), hours(30), { name: "Carols" });
    const id = await addExtra(o.admin, { eventId: ev, name: "Gospels", quantity: 1, place: "Church office" });
    await confirmEvent(o.admin, ev);
    const jobs = () => homeJobs(o.orgId, (p: Permission) => ROLE_PERMISSIONS.admin.has(p));
    expect((await jobs())[0]).toMatchObject({ kind: "pick", detail: "0 of 1 picked. First stop: Church office" });
    await moveExtra(o.admin, { eventId: ev, extraId: id, step: "pick" });
    expect((await jobs())[0]).toMatchObject({ kind: "send" });
    await moveExtra(o.admin, { eventId: ev, extraId: id, step: "send" });
    await sql`UPDATE events SET prep_start = now() - interval '9 hours', start_at = now() - interval '8 hours', end_at = now() - interval '3 hours', return_due = now() - interval '1 hour' WHERE id = ${ev}`;
    expect((await jobs())[0]).toMatchObject({ kind: "return", overdue: true });
    expect((await runReport(o.admin, "overdue")).rows).toMatchObject([{ name: "Gospels", qty: "1" }]);
    expect((await exportRows(o.admin, "requirements")).rows[0]).toEqual(expect.arrayContaining(["Gospels", "one-off", "Collect from Church office"]));
  });
});
