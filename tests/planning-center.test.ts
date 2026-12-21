import { beforeAll, describe, expect, it } from "vitest";
import { sql } from "@/server/db";
import {
  connect, decryptSecret, disconnect, encryptSecret, getConnection, importEvents, previewImport, updateFromPlanningCenter, type Fetch,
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
const fake: Fetch = async (url, init) => {
  state.calls.push({ url, auth: init.headers.Authorization });
  const ok = init.headers.Authorization === `Basic ${Buffer.from(`app1:${state.secret}`).toString("base64")}`;
  if (!ok) return { ok: false, status: 401, json: async () => ({}) };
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
    const rows = await previewImport(org.admin, days, fake);
    expect(rows.map((r) => r.name)).toEqual(["Christmas Carols", "Youth Night"]);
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
    const rows = await previewImport(org.admin, days, fake);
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
    expect((await previewImport(org.admin, days, fake)).find((r) => r.id === "101")!.changes).toEqual([]);
  });

  it("disconnecting keeps imported events", async () => {
    await disconnect(org.admin);
    expect((await getConnection(org.admin)).connected).toBe(false);
    expect((await sql`SELECT count(*)::int AS n FROM events WHERE organisation_id = ${org.orgId}`)[0].n).toBe(1);
    await expect(previewImport(org.admin, 30, fake)).rejects.toThrow(/isn't connected/);
  });
});
