import { beforeAll, describe, expect, it } from "vitest";
import { sql } from "@/server/db";
import {
  cleanToken, connect, decryptSecret, disconnect, encryptSecret, fetchCalendar, getConnection, importEvents, previewImport, updateFromPlanningCenter, type Fetch,
} from "@/server/services/planning-center";
import { makeOrg } from "./helpers";

process.env.SETTINGS_ENCRYPTION_KEY = "test-key-for-planning-center-0123456789";
let org: Awaited<ReturnType<typeof makeOrg>>;

// A fake Planning Center: two pages of event instances, with the parent events "included".
const state = {
  instances: [
    { id: "101", event: "9", name: "Christmas Carols", starts: "2027-12-20T18:00:00Z", ends: "2027-12-20T20:00:00Z", location: "Ministry Centre", approval: "A" },
    { id: "102", event: "10", name: "Youth Night", starts: "2027-12-22T19:00:00Z", ends: "2027-12-22T21:00:00Z", location: null, approval: "A" },
    { id: "103", event: "11", name: "Rejected booking", starts: "2027-12-23T19:00:00Z", ends: "2027-12-23T21:00:00Z", location: null, approval: "R" },
  ],
  calls: [] as { url: string; auth: string }[],
  secret: "s3cret",
};
const resource = (i: (typeof state.instances)[number]) => ({
  id: i.id, type: "EventInstance",
  attributes: { starts_at: i.starts, ends_at: i.ends, all_day_event: false, location: i.location, church_center_url: `https://example.churchcenter.com/calendar/event/${i.id}` },
  relationships: { event: { data: { id: i.event, type: "Event" } } },
});
const ev = (i: (typeof state.instances)[number]) => ({ id: i.event, type: "Event", attributes: { name: i.name, summary: "From PCO", approval_status: i.approval } });
// Services: one service type with two plans; the second has a rehearsal before its service.
const services = {
  plans: [
    { id: "7001", title: "Christmas Day", times: [{ id: "t1", type: "service", starts: "2027-12-25T10:30:00Z", ends: "2027-12-25T12:00:00Z" }] },
    { id: "7002", title: "Carols by Candlelight", times: [
      { id: "t2", type: "rehearsal", starts: "2027-12-24T15:00:00Z", ends: "2027-12-24T16:30:00Z" },
      { id: "t3", type: "service", starts: "2027-12-24T18:00:00Z", ends: "2027-12-24T19:30:00Z" }] },
    { id: "7003", title: "No times yet", times: [] },
  ],
};
const deny = new Set<string>();
const json = (body: unknown) => ({ ok: true, status: 200, json: async () => body });
const planRes = (p: (typeof services.plans)[number]) => ({
  id: p.id, type: "Plan", attributes: { title: p.title, planning_center_url: `https://services.planningcenteronline.com/plans/${p.id}` },
  relationships: { plan_times: { data: p.times.map((t) => ({ id: t.id, type: "PlanTime" })) } },
});
const timeRes = (p: (typeof services.plans)[number]) => p.times.map((t) => ({ id: t.id, type: "PlanTime", attributes: { time_type: t.type, starts_at: t.starts, ends_at: t.ends } }));
const fake: Fetch = async (url, init) => {
  state.calls.push({ url, auth: init.headers.Authorization });
  const ok = init.headers.Authorization === `Basic ${Buffer.from(`app1:${state.secret}`).toString("base64")}`;
  if (!ok) return { ok: false, status: 401, json: async () => ({}) };
  if (url.includes("/people/v2/me")) return json({ data: { id: "1", type: "Person", attributes: {} } });
  if (url.includes("/calendar/") && deny.has("calendar401")) return { ok: false, status: 401, json: async () => ({ errors: [{ title: "Unauthorized" }] }) };
  if ((url.includes("/services/") && deny.has("services")) || (url.includes("/calendar/") && deny.has("calendar"))) return { ok: false, status: 403, json: async () => ({}) };
  if (url.includes("/services/v2/service_types")) {
    const plan = /plans\/(\d+)/.exec(url);
    if (plan) { const p = services.plans.find((x) => x.id === plan[1])!; return json({ data: planRes(p), included: timeRes(p) }); }
    if (url.includes("/plans")) return json({ data: services.plans.map(planRes), included: services.plans.flatMap(timeRes), links: {} });
    const one = { id: "55", type: "ServiceType", attributes: { name: "Sunday Services" } };
    return json({ data: /service_types\/55/.test(url) ? one : [one] });
  }
  const one = /event_instances\/(\d+)/.exec(url);
  if (one) {
    const i = state.instances.find((x) => x.id === one[1])!;
    return { ok: true, status: 200, json: async () => ({ data: resource(i), included: [ev(i)] }) };
  }
  const page2 = url.includes("offset=2");
  const items = page2 ? state.instances.slice(2) : state.instances.slice(0, 2);
  return { ok: true, status: 200, json: async () => ({ data: items.map(resource), included: items.map(ev), links: page2 ? {} : { next: "https://api.planningcenteronline.com/calendar/v2/event_instances?offset=2" } }) };
};

beforeAll(async () => { org = await makeOrg(); });

describe("Planning Center import", () => {
  it("encrypts the secret and refuses a token Planning Center rejects", async () => {
    const enc = encryptSecret("hello");
    expect(enc).not.toContain("hello");
    expect(decryptSecret(enc)).toBe("hello");
    await expect(connect(org.admin, { appId: "app1", secret: "wrong" }, fake)).rejects.toThrow(/didn't accept/);
    expect((await getConnection(org.admin)).connected).toBe(false);
    await connect(org.admin, { appId: "app1", secret: "s3cret" }, fake);
    const c = await getConnection(org.admin);
    expect(c.connected).toBe(true);
    expect(c.enc).not.toContain("s3cret");
  });

  it("previews upcoming events across pages, hides rejected ones, and imports only those picked", async () => {
    const days = Math.ceil((Date.parse("2028-01-31T00:00:00Z") - Date.now()) / 86_400_000); // covers the fake dates
    const { rows } = await previewImport(org.admin, days, fake);
    expect(rows.filter((r) => r.source === "calendar").map((r) => r.name)).toEqual(["Christmas Carols", "Youth Night"]);
    expect(rows.every((r) => r.local === null)).toBe(true);

    const r = await importEvents(org.admin, { ids: ["101"], days, siteId: null, prepMinutes: 120, returnMinutes: 60 }, fake);
    expect(r.created).toEqual(["Christmas Carols"]);
    const [e] = await sql`SELECT name, venue, prep_start, start_at, return_due, external_id, status FROM events WHERE organisation_id = ${org.orgId}`;
    expect(e).toMatchObject({ name: "Christmas Carols", venue: "Ministry Centre", external_id: "101", status: "draft" });
    expect(new Date(e.prep_start).toISOString()).toBe("2027-12-20T16:00:00.000Z");
    expect(new Date(e.return_due).toISOString()).toBe("2027-12-20T21:00:00.000Z");

    // Importing again never duplicates.
    const again = await importEvents(org.admin, { ids: ["101"], days, siteId: null, prepMinutes: 0, returnMinutes: 0 }, fake);
    expect(again.created).toEqual([]);
    expect(again.skipped[0]).toMatch(/already EV-/);
    // Ids not in Planning Center's list are refused.
    await expect(importEvents(org.admin, { ids: ["999"], days, siteId: null, prepMinutes: 0, returnMinutes: 0 }, fake)).rejects.toThrow(/no longer/);
  });

  it("shows changes made in Planning Center and applies them only when asked, keeping prep and return margins", async () => {
    const days = 800;
    state.instances[0].starts = "2027-12-20T17:00:00Z";
    state.instances[0].location = "Ladycroft";
    const { rows } = await previewImport(org.admin, days, fake);
    const carol = rows.find((r) => r.id === "101")!;
    expect(carol.local).not.toBeNull();
    expect(carol.changes).toEqual(["start time changed", 'location is now "Ladycroft"']);
    const [before] = await sql`SELECT id, start_at FROM events WHERE external_id = '101' AND organisation_id = ${org.orgId}`;
    expect(new Date(before.start_at).toISOString()).toBe("2027-12-20T18:00:00.000Z"); // not changed silently

    await updateFromPlanningCenter(org.admin, before.id, fake);
    const [after] = await sql`SELECT prep_start, start_at, venue FROM events WHERE id = ${before.id}`;
    expect(new Date(after.start_at).toISOString()).toBe("2027-12-20T17:00:00.000Z");
    expect(new Date(after.prep_start).toISOString()).toBe("2027-12-20T15:00:00.000Z");
    expect(after.venue).toBe("Ladycroft");
    expect((await previewImport(org.admin, days, fake)).rows.find((r) => r.id === "101")!.changes).toEqual([]);
  });

  it("lists Services plans from their earliest time (rehearsal included) to their last, and imports and updates them", async () => {
    const days = 800;
    const { rows } = await previewImport(org.admin, days, fake);
    const svc = rows.filter((r) => r.source === "services");
    expect(svc.map((r) => r.name)).toEqual(["Sunday Services: Carols by Candlelight", "Sunday Services: Christmas Day"]); // plan with no times left out
    const candle = svc[0];
    expect(candle).toMatchObject({ id: "services:55:7002", startsAt: "2027-12-24T15:00:00Z", endsAt: "2027-12-24T19:30:00Z" });

    await importEvents(org.admin, { ids: [candle.id], days, siteId: null, prepMinutes: 30, returnMinutes: 30 }, fake);
    const [e] = await sql`SELECT id, prep_start, start_at, end_at, notes FROM events WHERE organisation_id = ${org.orgId} AND external_id = 'services:55:7002'`;
    expect(new Date(e.start_at).toISOString()).toBe("2027-12-24T15:00:00.000Z");
    expect(new Date(e.prep_start).toISOString()).toBe("2027-12-24T14:30:00.000Z");
    expect(e.notes).toMatch(/Services/);

    services.plans[1].times[0].starts = "2027-12-24T14:00:00Z"; // rehearsal moved earlier
    const changed = (await previewImport(org.admin, days, fake)).rows.find((r) => r.id === candle.id)!;
    expect(changed.changes).toEqual(["start time changed"]);
    await updateFromPlanningCenter(org.admin, e.id, fake);
    const [after] = await sql`SELECT prep_start, start_at FROM events WHERE id = ${e.id}`;
    expect(new Date(after.start_at).toISOString()).toBe("2027-12-24T14:00:00.000Z");
    expect(new Date(after.prep_start).toISOString()).toBe("2027-12-24T13:30:00.000Z");
  });

  it("works with a token that can only see one of Calendar or Services, and says so", async () => {
    deny.add("calendar");
    const r = await previewImport(org.admin, 800, fake);
    expect(r.rows.every((x) => x.source === "services")).toBe(true);
    expect(r.notes[0]).toMatch(/can't see Planning Center Calendar/);
    deny.add("services");
    await expect(previewImport(org.admin, 800, fake)).rejects.toThrow(/Calendar or Services/);
    deny.clear();
  });

  it("connects when the token is valid even if Calendar answers 401, and says which product it can't read", async () => {
    const other = await makeOrg();
    deny.add("calendar401");
    await connect(other.admin, { appId: "app1", secret: state.secret }, fake);
    expect((await getConnection(other.admin)).connected).toBe(true);
    const r = await previewImport(other.admin, 800, fake);
    expect(r.rows.every((x) => x.source === "services")).toBe(true);
    deny.add("services");
    const third = await makeOrg();
    await expect(connect(third.admin, { appId: "app1", secret: state.secret }, fake)).rejects.toThrow(/accepted the token, but it can't read Calendar \(401\) or Services \(403\)/);
    deny.clear();
  });

  it("cleans pasted tokens and passes on Planning Center's own error text", async () => {
    expect(cleanToken(" ab12 \n cd34\u200B\u00A0")).toBe("ab12cd34");
    const other = await makeOrg();
    const says: Fetch = async () => ({ ok: false, status: 401, json: async () => ({ errors: [{ title: "Unauthorized", detail: "Invalid token" }] }) });
    await expect(connect(other.admin, { appId: "x", secret: "y" }, says)).rejects.toThrow(/it said: "Unauthorized: Invalid token".*Client ID of 1 characters and a Secret of 1 characters/);
    // The header is exactly Basic base64("<client id>:<secret>") of the cleaned values, Client ID first.
    let header = "";
    const capture: Fetch = async (_u, init) => { header = init.headers.Authorization; return { ok: false, status: 401, json: async () => ({}) }; };
    const id = "pco_x_" + "a1".repeat(30), sec = "pco_s_" + "Zz9_".repeat(15);
    await expect(connect(other.admin, { appId: ` ${id}\n`, secret: `${sec}\u200B` }, capture)).rejects.toThrow();
    expect(header.startsWith("Basic ")).toBe(true);
    expect(Buffer.from(header.slice(6), "base64").toString("utf8")).toBe(`${id}:${sec}`);
    // A secret pasted with a trailing line break still connects.
    await connect(other.admin, { appId: " app1 ", secret: "s3cret\n" }, fake);
    expect((await getConnection(other.admin)).connected).toBe(true);
  });

  it("skips items in a format it doesn't recognise instead of importing bad dates", async () => {
    const odd: Fetch = async () => ({ ok: true, status: 200, json: async () => ({ data: [
      { id: "1", type: "EventInstance", attributes: { starts_at: "2027-01-10T10:00:00Z", ends_at: "2027-01-10T12:00:00Z" }, relationships: {} },
      { id: "2", type: "EventInstance", attributes: { start_time: "2027-01-11T10:00:00Z" }, relationships: {} },
    ] }) });
    const rows = await fetchCalendar({ appId: "a", secret: "b" }, 3650, odd, new Date("2027-01-01T00:00:00Z"));
    expect(rows.map((r) => r.id)).toEqual(["1"]);
  });

  it("disconnecting keeps imported events", async () => {
    await disconnect(org.admin);
    expect((await getConnection(org.admin)).connected).toBe(false);
    expect((await sql`SELECT count(*)::int AS n FROM events WHERE organisation_id = ${org.orgId}`)[0].n).toBe(2);
    await expect(previewImport(org.admin, 30, fake)).rejects.toThrow(/isn't connected/);
  });
});
