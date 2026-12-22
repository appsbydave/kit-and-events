/**
 * Planning Center import: Calendar events and Services plans.
 *
 * Uses a Planning Center Personal Access Token (Client ID + secret, sent
 * with HTTP Basic auth, as Planning Center documents for a single church's
 * own server). The secret is stored encrypted with SETTINGS_ENCRYPTION_KEY.
 *
 * Importing is always a person's choice: upcoming Planning Center events are
 * listed, and only the ones picked become events here. Later changes in
 * Planning Center are shown against the imported event and applied only when
 * someone presses "Update from Planning Center" (never silently).
 */
import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import { sql as rootSql } from "@/server/db";
import { DomainError } from "@/server/errors";
import { createEvent, updateEvent } from "./events";
import type { Actor } from "./inventory";
import { siteHasBuiltIn } from "./built-in";
import { audit } from "./reservations";

/** Planning Center's API. PLANNING_CENTER_API_URL only exists so browser tests can point at a stand-in server. */
const pcoBase = () => process.env.PLANNING_CENTER_API_URL || "https://api.planningcenteronline.com";
export type Fetch = (url: string, init: { headers: Record<string, string> }) => Promise<{ ok: boolean; status: number; url?: string; redirected?: boolean; json(): Promise<unknown> }>;
const defaultFetch: Fetch = (url, init) => fetch(url, { ...init, cache: "no-store" });

// ---------------------------------------------------------------- secrets

function key() {
  const k = process.env.SETTINGS_ENCRYPTION_KEY;
  if (!k || k.length < 16) throw new DomainError("The server isn't set up to store connection secrets yet (SETTINGS_ENCRYPTION_KEY is missing). Ask whoever looks after the hosting to add it.");
  return createHash("sha256").update(k).digest();
}
export function encryptSecret(plain: string) {
  const iv = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", key(), iv);
  const body = Buffer.concat([c.update(plain, "utf8"), c.final()]);
  return ["v1", iv.toString("base64"), c.getAuthTag().toString("base64"), body.toString("base64")].join(".");
}
export function decryptSecret(enc: string) {
  const [v, iv, tag, body] = enc.split(".");
  if (v !== "v1") throw new DomainError("Stored secret is in an unknown format. Reconnect Planning Center.");
  try {
    const d = createDecipheriv("aes-256-gcm", key(), Buffer.from(iv, "base64"));
    d.setAuthTag(Buffer.from(tag, "base64"));
    return Buffer.concat([d.update(Buffer.from(body, "base64")), d.final()]).toString("utf8");
  } catch {
    throw new DomainError("The stored Planning Center secret can't be read (the encryption key may have changed). Reconnect Planning Center.");
  }
}

// ---------------------------------------------------------------- API

type Creds = { appId: string; secret: string };

/** Planning Center errors are JSON:API: { errors: [{ title, detail }] }. */
async function pcoErrorDetail(res: { json(): Promise<unknown> }) {
  try {
    const b = (await res.json()) as { errors?: { title?: string; detail?: string }[] };
    const e = b?.errors?.[0];
    const t = [e?.title, e?.detail].filter(Boolean).join(": ");
    return t ? t.slice(0, 200) : null;
  } catch { return null; }
}

/** Tokens are plain hex/alphanumeric strings; copying on a phone can add spaces, line breaks or invisible characters. */
export const cleanToken = (v: string | null | undefined) => (v ?? "").replace(/[\s\u200B-\u200D\uFEFF\u00A0]/g, "");

/** What kind of characters a credential holds, for the log; never the value itself. */
const shape = (v: string) => /^[0-9a-f]+$/.test(v) ? "hex" : /^[A-Za-z0-9_]+$/.test(v) ? "letters/digits/_" : `other characters: ${[...new Set(v.replace(/[A-Za-z0-9_]/g, ""))].map((c) => "U+" + c.codePointAt(0)!.toString(16)).join(" ")}`;

async function pcoGet(creds: Creds, path: string, f: Fetch) {
  const auth = Buffer.from(`${creds.appId}:${creds.secret}`).toString("base64");
  let res;
  try {
    res = await f(path.startsWith("http") ? path : pcoBase() + path, { headers: { Authorization: `Basic ${auth}`, Accept: "application/json", "User-Agent": "KitAndEvents/1.0 (+https://kitlist.appsbydave.com)" } });
  } catch (e) {
    console.warn("[planning-center] request failed", path.replace(/\?.*/, ""), String(e));
    throw new DomainError("Couldn't reach Planning Center. Check the internet connection and try again.");
  }
  if (!res.ok) {
    // Log what Planning Center said (status and its error text; never the credentials) so failures can be diagnosed.
    const detail = await pcoErrorDetail(res);
    console.warn("[planning-center]", res.status, path.replace(/\?.*/, ""), detail ?? "(no error detail)", `app id length ${creds.appId.length} (${shape(creds.appId)}, starts ${creds.appId.slice(0, 8)}), secret length ${creds.secret.length} (${shape(creds.secret)}), redirected ${res.redirected ?? false} to ${res.url ? new URL(res.url).host : "?"}`);
    if (res.status === 401) throw new DomainError(
      "Planning Center didn't accept the Client ID and secret" + (detail ? ` (it said: "${detail}")` : "") + `. We sent a Client ID of ${creds.appId.length} characters and a Secret of ${creds.secret.length} characters; check those match what Planning Center showed, and that the Client ID and Secret aren't swapped.`, "unauthenticated");
  }
  if (res.status === 401) throw new DomainError("Planning Center didn't accept the Client ID and secret. Create a new token at api.planningcenteronline.com/personal_access_tokens and copy both again.", "unauthenticated");
  if (res.status === 403) throw new DomainError("This Planning Center token can't see that part of Planning Center. The person who made it needs access to Calendar or Services.", "forbidden");
  if (res.status === 429) throw new DomainError("Planning Center is limiting requests right now. Wait a minute and try again.");
  if (!res.ok) throw new DomainError(`Planning Center returned an error (${res.status}). Try again later.`);
  return (await res.json()) as { data: unknown; included?: unknown[]; links?: { next?: string } };
}

/**
 * One importable item. `id` is what's stored as the event's external_id:
 * a Calendar event instance id (digits), or "services:<serviceTypeId>:<planId>".
 */
export type PcoInstance = {
  id: string; eventId: string; name: string; startsAt: string; endsAt: string; allDay: boolean;
  location: string | null; summary: string | null; approval: string | null; url: string | null;
  source: "calendar" | "services"; group: string | null;
};

type JsonApi = { id: string; type: string; attributes: Record<string, unknown>; relationships?: Record<string, { data?: { id: string; type: string } | null }> };

/** A real timestamp, not "undefined"/"null"/garbage. Planning Center API versions can rename fields, so never trust them blindly. */
const isTime = (v: unknown): v is string => typeof v === "string" && !Number.isNaN(Date.parse(v));

/** Log (field names only, never values) when Planning Center sends a shape we don't recognise. */
function warnShape(what: string, sample: JsonApi) {
  console.warn("[planning-center] unrecognised", what, "format; attributes present:", Object.keys(sample.attributes ?? {}).sort().join(","));
}

function mapInstance(i: JsonApi, events: Map<string, JsonApi>): PcoInstance {
  const evId = i.relationships?.event?.data?.id ?? "";
  const ev = events.get(evId)?.attributes ?? {};
  const s = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : null);
  return {
    id: i.id, eventId: evId, name: s(ev.name) ?? s(i.attributes.name) ?? "Untitled event",
    startsAt: String(i.attributes.starts_at), endsAt: String(i.attributes.ends_at), allDay: Boolean(i.attributes.all_day_event),
    location: s(i.attributes.location), summary: s(ev.summary) ?? s(ev.description), approval: s(ev.approval_status),
    url: s(i.attributes.church_center_url) ?? (evId ? `https://calendar.planningcenteronline.com/events/${evId}` : null),
    source: "calendar", group: null,
  };
}

/** Upcoming Calendar event instances, soonest first, up to `days` ahead. */
export async function fetchCalendar(creds: Creds, days: number, f: Fetch = defaultFetch, now = new Date()): Promise<PcoInstance[]> {
  const until = now.getTime() + days * 86_400_000;
  const out: PcoInstance[] = [];
  let next: string | undefined = "/calendar/v2/event_instances?filter=future&include=event&per_page=100";
  for (let page = 0; next && page < 20; page++) {
    const body = await pcoGet(creds, next, f);
    const events = new Map(((body.included ?? []) as JsonApi[]).filter((x) => x.type === "Event").map((x) => [x.id, x]));
    for (const i of body.data as JsonApi[]) {
      if (isTime(i.attributes?.starts_at) && isTime(i.attributes?.ends_at)) out.push(mapInstance(i, events));
      else warnShape("Calendar event instance", i);
    }
    next = body.links?.next;
  }
  return out.filter((i) => new Date(i.startsAt).getTime() <= until && i.approval !== "R").sort((a, b) => a.startsAt.localeCompare(b.startsAt));
}

// ---------------------------------------------------------------- Services

/** A Services plan as one item: from the earliest of its times (rehearsals included, since kit is needed then) to the latest. */
function mapPlan(p: JsonApi, typeId: string, typeName: string, times: Map<string, JsonApi>): PcoInstance | null {
  const ts = (p.relationships?.plan_times as { data?: { id: string }[] } | undefined)?.data?.map((d) => times.get(d.id)).filter((t): t is JsonApi => !!t) ?? [];
  const starts = ts.map((t) => t.attributes.starts_at).filter(isTime).sort();
  const ends = ts.map((t) => (isTime(t.attributes.ends_at) ? t.attributes.ends_at : t.attributes.starts_at)).filter(isTime).sort();
  if (ts.length && !starts.length) warnShape("Services plan time", ts[0]);
  if (!starts.length) return null; // a plan with no times can't be booked yet
  const s = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : null);
  const title = s(p.attributes.title) ?? s(p.attributes.series_title) ?? s(p.attributes.dates) ?? "Service";
  return {
    id: `services:${typeId}:${p.id}`, eventId: p.id, name: `${typeName}: ${title}`, startsAt: starts[0], endsAt: ends[ends.length - 1],
    allDay: false, location: null, summary: s(p.attributes.series_title), approval: null, url: s(p.attributes.planning_center_url),
    source: "services", group: typeName,
  };
}

/** Upcoming Services plans across every service type, soonest first, up to `days` ahead. */
export async function fetchServices(creds: Creds, days: number, f: Fetch = defaultFetch, now = new Date()): Promise<PcoInstance[]> {
  const until = now.getTime() + days * 86_400_000;
  const types = (await pcoGet(creds, "/services/v2/service_types?per_page=100", f)).data as JsonApi[];
  const out: PcoInstance[] = [];
  for (const t of types) {
    const typeName = String(t.attributes.name ?? "Service");
    let next: string | undefined = `/services/v2/service_types/${t.id}/plans?filter=future&include=plan_times&order=sort_date&per_page=50`;
    for (let page = 0; next && page < 10; page++) {
      const body = await pcoGet(creds, next, f);
      const times = new Map(((body.included ?? []) as JsonApi[]).filter((x) => x.type === "PlanTime").map((x) => [x.id, x]));
      const plans = (body.data as JsonApi[]).map((p) => mapPlan(p, t.id, typeName, times)).filter((x): x is PcoInstance => !!x);
      out.push(...plans);
      // Plans come soonest first, so stop once past the window.
      next = plans.some((p) => new Date(p.startsAt).getTime() > until) ? undefined : body.links?.next;
    }
  }
  return out.filter((i) => new Date(i.startsAt).getTime() <= until);
}

/**
 * Everything importable from both Calendar and Services, soonest first.
 * A token that can only see one of them still works; the other is noted.
 */
export async function fetchUpcoming(creds: Creds, days: number, f: Fetch = defaultFetch, now = new Date()) {
  const notes: string[] = [];
  const part = async (label: string, fn: () => Promise<PcoInstance[]>) => {
    try { return await fn(); } catch (e) {
      // 403, or a 401 from one product after the token itself was accepted, means no access to that product.
      if (e instanceof DomainError && (e.code === "forbidden" || e.code === "unauthenticated")) { notes.push(`This token can't see Planning Center ${label}, so ${label} isn't listed.`); return []; }
      throw e;
    }
  };
  const items = [...await part("Calendar", () => fetchCalendar(creds, days, f, now)), ...await part("Services", () => fetchServices(creds, days, f, now))];
  if (notes.length === 2) throw new DomainError("This Planning Center token can't see Calendar or Services. The person who made it needs access to at least one of them.");
  return { items: items.sort((a, b) => a.startsAt.localeCompare(b.startsAt)), notes };
}

export async function fetchInstance(creds: Creds, id: string, f: Fetch = defaultFetch) {
  const svc = /^services:(\d+):(\d+)$/.exec(id);
  if (svc) {
    const [type, body] = await Promise.all([
      pcoGet(creds, `/services/v2/service_types/${svc[1]}`, f),
      pcoGet(creds, `/services/v2/service_types/${svc[1]}/plans/${svc[2]}?include=plan_times`, f),
    ]);
    const times = new Map(((body.included ?? []) as JsonApi[]).filter((x) => x.type === "PlanTime").map((x) => [x.id, x]));
    const plan = mapPlan(body.data as JsonApi, svc[1], String((type.data as JsonApi).attributes.name ?? "Service"), times);
    if (!plan) throw new DomainError("That plan no longer has any times in Planning Center, so there's nothing to update from.");
    return plan;
  }
  if (!/^\d+$/.test(id)) throw new DomainError("That isn't a Planning Center event.");
  const body = await pcoGet(creds, `/calendar/v2/event_instances/${id}?include=event`, f);
  const events = new Map(((body.included ?? []) as JsonApi[]).filter((x) => x.type === "Event").map((x) => [x.id, x]));
  const inst = body.data as JsonApi;
  if (!isTime(inst.attributes?.starts_at) || !isTime(inst.attributes?.ends_at)) {
    warnShape("Calendar event instance", inst);
    throw new DomainError("Planning Center sent this event in a format the app doesn't recognise, so nothing was changed.");
  }
  return mapInstance(inst, events);
}

// ---------------------------------------------------------------- connection

export async function getConnection(actor: Actor, sql = rootSql) {
  const [o] = await sql<{ pco_app_id: string | null; pco_secret_enc: string | null; pco_connected_at: Date | null; by: string | null }[]>`
    SELECT o.pco_app_id, o.pco_secret_enc, o.pco_connected_at, u.display_name AS by
    FROM organisations o LEFT JOIN users u ON u.id = o.pco_connected_by WHERE o.id = ${actor.organisationId}`;
  return { connected: !!(o.pco_app_id && o.pco_secret_enc), appId: o.pco_app_id, connectedAt: o.pco_connected_at, by: o.by, enc: o.pco_secret_enc };
}

async function creds(actor: Actor, sql = rootSql): Promise<Creds> {
  const c = await getConnection(actor, sql);
  if (!c.connected) throw new DomainError("Planning Center isn't connected yet. An administrator can connect it in Settings.");
  return { appId: c.appId!, secret: decryptSecret(c.enc!) };
}

/** Check the token against Planning Center, then store it (secret encrypted). */
export async function connect(actor: Actor, input: { appId: string; secret: string }, f: Fetch = defaultFetch, sql = rootSql) {
  const appId = cleanToken(input.appId), secret = cleanToken(input.secret);
  if (!appId || !secret) throw new DomainError("Enter both the Client ID and the Secret.");
  const c = { appId, secret };
  // 1. Is the token itself valid? /people/v2/me works for any valid token, whatever products it can see.
  await pcoGet(c, "/people/v2/me", f);
  // 2. Can it see Calendar and/or Services? Planning Center may answer 401 or 403 for a product the person can't use.
  const probe = async (path: string) => {
    try { await pcoGet(c, path, f); return "ok"; } catch (e) {
      if (e instanceof DomainError && (e.code === "forbidden" || e.code === "unauthenticated")) return e.code === "forbidden" ? "403" : "401";
      throw e;
    }
  };
  const calendar = await probe("/calendar/v2/event_instances?filter=future&per_page=1");
  const services = await probe("/services/v2/service_types?per_page=1");
  console.info("[planning-center] connect: token accepted; calendar", calendar, "services", services);
  if (calendar !== "ok" && services !== "ok") throw new DomainError(
    `Planning Center accepted the token, but it can't read Calendar (${calendar}) or Services (${services}). ` +
    "The person who created the token needs access to Calendar or Services in Planning Center, and the token must include those products.");
  await sql`UPDATE organisations SET pco_app_id = ${appId}, pco_secret_enc = ${encryptSecret(secret)}, pco_connected_at = now(), pco_connected_by = ${actor.id}
            WHERE id = ${actor.organisationId}`;
  await audit(sql, actor, "organisation", actor.organisationId, "pco.connect", "Connected Planning Center");
}

export async function disconnect(actor: Actor, sql = rootSql) {
  await sql`UPDATE organisations SET pco_app_id = NULL, pco_secret_enc = NULL, pco_connected_at = NULL, pco_connected_by = NULL WHERE id = ${actor.organisationId}`;
  await audit(sql, actor, "organisation", actor.organisationId, "pco.disconnect", "Disconnected Planning Center (imported events are kept)");
}

// ---------------------------------------------------------------- import

const snap = (i: PcoInstance) => ({ name: i.name, startsAt: i.startsAt, endsAt: i.endsAt, location: i.location });
const MIN = 60_000;

export type PreviewRow = PcoInstance & {
  local: { id: string; reference: string; status: string } | null;
  changes: string[];
};

/** Upcoming Planning Center events, each marked new, already imported, or changed since import. */
export async function previewImport(actor: Actor, days: number, f: Fetch = defaultFetch, sql = rootSql): Promise<{ rows: PreviewRow[]; notes: string[] }> {
  const { items: list, notes } = await fetchUpcoming(await creds(actor, sql), days, f);
  const ids = list.map((i) => i.id);
  const locals = ids.length ? await sql<{ id: string; reference: string; status: string; external_id: string; external_snapshot: ReturnType<typeof snap> }[]>`
    SELECT id, reference, status, external_id, external_snapshot FROM events
    WHERE organisation_id = ${actor.organisationId} AND external_source = 'planning_center' AND external_id = ANY(${ids})` : [];
  const byExt = new Map(locals.map((l) => [l.external_id, l]));
  const rows = list.map((i) => {
    const l = byExt.get(i.id);
    return { ...i, local: l ? { id: l.id, reference: l.reference, status: l.status } : null, changes: l ? describeChanges(l.external_snapshot, i) : [] };
  });
  return { rows, notes };
}

export function describeChanges(before: ReturnType<typeof snap>, now: PcoInstance) {
  const c: string[] = [];
  if (before.name !== now.name) c.push(`name is now "${now.name}"`);
  if (new Date(before.startsAt).getTime() !== new Date(now.startsAt).getTime()) c.push("start time changed");
  if (new Date(before.endsAt).getTime() !== new Date(now.endsAt).getTime()) c.push("end time changed");
  if ((before.location ?? null) !== (now.location ?? null)) c.push(`location is now "${now.location ?? "none"}"`);
  return c;
}

export async function importEvents(
  actor: Actor,
  input: { ids: string[]; days: number; siteId: string | null; prepMinutes: number; returnMinutes: number },
  f: Fetch = defaultFetch,
  sql = rootSql,
) {
  if (!input.ids.length) throw new DomainError("Tick at least one event to import.");
  if (!(input.prepMinutes >= 0) || !(input.returnMinutes >= 0)) throw new DomainError("Preparation and return times must be zero or more minutes.");
  // Re-read from Planning Center rather than trusting the form.
  const { items: list } = await fetchUpcoming(await creds(actor, sql), input.days, f);
  const wanted = list.filter((i) => input.ids.includes(i.id));
  if (wanted.length !== input.ids.length) throw new DomainError("Some of those events are no longer in Planning Center's upcoming list. Refresh and try again.");
  const [org] = await sql<{ t: number }[]>`SELECT default_turnaround_minutes AS t FROM organisations WHERE id = ${actor.organisationId}`;
  // Choosing one of our venues with built-in kit means the event is there; the van, say, is only where kit comes from.
  const venueSiteId = input.siteId && (await siteHasBuiltIn(sql, actor, input.siteId)) ? input.siteId : null;
  const created: string[] = [], skipped: string[] = [];
  for (const i of wanted) {
    const [exists] = await sql`SELECT reference FROM events WHERE organisation_id = ${actor.organisationId} AND external_source = 'planning_center' AND external_id = ${i.id}`;
    if (exists) { skipped.push(`${i.name} (already ${exists.reference})`); continue; }
    const start = new Date(i.startsAt), end = new Date(i.endsAt);
    await createEvent(actor, {
      name: i.name, siteId: input.siteId, venueSiteId, venue: i.location, description: i.summary,
      prepStart: new Date(start.getTime() - input.prepMinutes * MIN), startAt: start, endAt: end,
      returnDue: new Date(end.getTime() + input.returnMinutes * MIN), turnaroundMinutes: org.t,
      notes: i.source === "services" ? "Imported from Planning Center Services." : "Imported from Planning Center Calendar.",
    }, sql, { source: "planning_center", id: i.id, url: i.url, snapshot: snap(i) });
    created.push(i.name);
  }
  return { created, skipped };
}

/** Apply Planning Center's current name, times and location to an imported event, keeping its prep and return margins. */
export async function updateFromPlanningCenter(actor: Actor, eventId: string, f: Fetch = defaultFetch, sql = rootSql) {
  const [e] = await sql`SELECT * FROM events WHERE id = ${eventId} AND organisation_id = ${actor.organisationId} AND external_source = 'planning_center'`;
  if (!e) throw new DomainError("That event wasn't imported from Planning Center.", "not_found");
  const i = await fetchInstance(await creds(actor, sql), e.external_id, f);
  const start = new Date(i.startsAt), end = new Date(i.endsAt);
  const prep = new Date(e.start_at).getTime() - new Date(e.prep_start).getTime();
  const back = new Date(e.return_due).getTime() - new Date(e.end_at).getTime();
  await updateEvent(actor, eventId, e.version, {
    name: i.name, eventType: e.event_type, description: e.description, siteId: e.site_id, venueSiteId: e.venue_site_id, venue: i.location ?? e.venue,
    department: e.department, leaderName: e.leader_name, prepStart: new Date(start.getTime() - prep), dispatchAt: e.dispatch_at,
    startAt: start, endAt: end, returnDue: new Date(end.getTime() + back), turnaroundMinutes: e.turnaround_minutes,
    notes: e.notes, accessInstructions: e.access_instructions,
  }, sql);
  await sql`UPDATE events SET external_snapshot = ${sql.json(snap(i) as never)}, external_synced_at = now(), external_url = ${i.url} WHERE id = ${eventId}`;
  await audit(sql, actor, "event", eventId, "pco.update", `Updated from Planning Center: ${describeChanges(e.external_snapshot, i).join(", ") || "no differences"}`);
}
