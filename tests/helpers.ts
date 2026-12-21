import { randomUUID } from "node:crypto";
import { sql } from "@/server/db";
import type { Actor } from "@/server/services/inventory";
import type { Role } from "@/server/permissions";

/** Fresh organisation per test file so tests never interfere. */
export async function makeOrg(name = "Test org " + randomUUID().slice(0, 6)) {
  const [o] = await sql<{ id: string }[]>`INSERT INTO organisations (name) VALUES (${name}) RETURNING id`;
  const admin = await makeUser(o.id, "admin");
  return { orgId: o.id, admin };
}

export async function makeUser(orgId: string, role: Role, siteId: string | null = null): Promise<Actor> {
  const [u] = await sql<{ id: string }[]>`
    INSERT INTO users (organisation_id, email, display_name, password_hash)
    VALUES (${orgId}, ${randomUUID() + "@example.test"}, ${role + " user"}, 'x') RETURNING id`;
  await sql`INSERT INTO user_roles (user_id, role, site_id) VALUES (${u.id}, ${role}, ${siteId})`;
  return { id: u.id, organisationId: orgId };
}

export async function makeLocation(orgId: string, name: string, type: string, parentId: string | null = null, sortOrder = 0) {
  const [l] = await sql<{ id: string }[]>`
    INSERT INTO locations (organisation_id, parent_id, name, type, sort_order)
    VALUES (${orgId}, ${parentId}, ${name}, ${type}::location_type, ${sortOrder}) RETURNING id`;
  return l.id;
}

export async function makeProduct(orgId: string, name: string, tracking: "serialised" | "bulk" | "consumable", extra: { allowsDecimal?: boolean } = {}) {
  const [p] = await sql<{ id: string }[]>`
    INSERT INTO products (organisation_id, name, code, tracking_type, allows_decimal)
    VALUES (${orgId}, ${name}, ${name.toUpperCase().replace(/\W+/g, "-") + "-" + randomUUID().slice(0, 4)}, ${tracking}, ${extra.allowsDecimal ?? false})
    RETURNING id`;
  return p.id;
}

/** Event with explicit reservation window: prep_start..return_due, zero turnaround unless given. */
export async function makeEventAt(actor: Actor, start: string, end: string, opts: { siteId?: string; turnaround?: number; name?: string } = {}) {
  const { createEvent } = await import("@/server/services/events");
  return createEvent(actor, {
    name: opts.name ?? "Event " + start,
    siteId: opts.siteId ?? null,
    prepStart: new Date(start),
    startAt: new Date(start),
    endAt: new Date(end),
    returnDue: new Date(end),
    turnaroundMinutes: opts.turnaround ?? 0,
  });
}
