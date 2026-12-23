/**
 * Event planning service: events, requirement snapshots from kits/templates,
 * confirmation (reservation), cancellation and duplication.
 */
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { sql as rootSql } from "@/server/db";
import { DomainError } from "@/server/errors";
import { round3 } from "./availability-core";
import { inTransaction, type Actor, type Tx } from "./inventory";
import { audit, autoAllocate, requirementStatus } from "./reservations";

type Q = Tx | typeof rootSql;

export const eventInputSchema = z
  .object({
    name: z.string().trim().min(1, "Enter an event name"),
    eventType: z.string().trim().optional().nullable(),
    description: z.string().optional().nullable(),
    siteId: z.string().uuid().optional().nullable(),
    /** Which of our own sites it is held at; that site's built-in kit is then included. */
    venueSiteId: z.string().uuid().optional().nullable(),
    venue: z.string().optional().nullable(),
    department: z.string().optional().nullable(),
    leaderName: z.string().optional().nullable(),
    prepStart: z.coerce.date(),
    dispatchAt: z.coerce.date().optional().nullable(),
    startAt: z.coerce.date(),
    endAt: z.coerce.date(),
    returnDue: z.coerce.date(),
    turnaroundMinutes: z.coerce.number().int().min(0).default(60),
    notes: z.string().optional().nullable(),
    accessInstructions: z.string().optional().nullable(),
    isDemo: z.boolean().optional(),
  })
  .refine((v) => v.prepStart <= v.startAt, { message: "Preparation must start before the event", path: ["prepStart"] })
  .refine((v) => v.startAt < v.endAt, { message: "The event must end after it starts", path: ["endAt"] })
  .refine((v) => v.endAt <= v.returnDue, { message: "Equipment return must be at or after the event end", path: ["returnDue"] });
export type EventInput = z.infer<typeof eventInputSchema>;

async function nextReference(q: Q) {
  const [r] = await q<{ n: string }[]>`SELECT nextval('event_reference_seq')::text AS n`;
  return `EV-${r.n.padStart(5, "0")}`;
}

export type ExternalLink = { source: "planning_center"; id: string; url: string | null; snapshot: Record<string, unknown> };

export async function createEvent(actor: Actor, raw: unknown, sql = rootSql, external: ExternalLink | null = null) {
  const v = eventInputSchema.parse(raw);
  return inTransaction(async (tx) => {
    const ref = await nextReference(tx);
    const [e] = await tx<{ id: string }[]>`
      INSERT INTO events (organisation_id, reference, name, event_type, description, site_id, venue_site_id, venue, department,
        organiser_id, leader_name, prep_start, dispatch_at, start_at, end_at, return_due, turnaround_minutes,
        notes, access_instructions, is_demo, created_by,
        external_source, external_id, external_url, external_snapshot, external_synced_at)
      VALUES (${actor.organisationId}, ${ref}, ${v.name}, ${v.eventType ?? null}, ${v.description ?? null}, ${v.siteId ?? null}, ${v.venueSiteId ?? null},
        ${v.venue ?? null}, ${v.department ?? null}, ${actor.id}, ${v.leaderName ?? null}, ${v.prepStart},
        ${v.dispatchAt ?? null}, ${v.startAt}, ${v.endAt}, ${v.returnDue}, ${v.turnaroundMinutes},
        ${v.notes ?? null}, ${v.accessInstructions ?? null}, ${v.isDemo ?? false}, ${actor.id},
        ${external?.source ?? null}, ${external?.id ?? null}, ${external?.url ?? null},
        ${external ? tx.json(external.snapshot as never) : null}, ${external ? new Date() : null})
      RETURNING id`;
    await audit(tx, actor, "event", e.id, "create", `Created event ${ref} ${v.name}`);
    return e.id;
  }, sql);
}

/**
 * Update event details. If the timeline changes, every live allocation's period
 * is moved and revalidated: serialised clashes fail via the exclusion
 * constraint; bulk over-booking is detected and the update rejected.
 */
export async function updateEvent(actor: Actor, eventId: string, expectedVersion: number, raw: unknown, sql = rootSql) {
  const v = eventInputSchema.parse(raw);
  return inTransaction(async (tx) => {
    const [cur] = await tx`SELECT version, status FROM events WHERE id = ${eventId} AND organisation_id = ${actor.organisationId} FOR UPDATE`;
    if (!cur) throw new DomainError("Event not found.", "not_found");
    if (cur.version !== expectedVersion)
      throw new DomainError("Someone else changed this event. Reload to see their changes.", "stale");
    if (["closed", "cancelled"].includes(cur.status)) throw new DomainError("Closed or cancelled events cannot be edited.", "conflict");
    await tx`
      UPDATE events SET name = ${v.name}, event_type = ${v.eventType ?? null}, description = ${v.description ?? null},
        site_id = ${v.siteId ?? null}, venue_site_id = ${v.venueSiteId ?? null}, venue = ${v.venue ?? null}, department = ${v.department ?? null},
        leader_name = ${v.leaderName ?? null}, prep_start = ${v.prepStart}, dispatch_at = ${v.dispatchAt ?? null},
        start_at = ${v.startAt}, end_at = ${v.endAt}, return_due = ${v.returnDue},
        turnaround_minutes = ${v.turnaroundMinutes}, notes = ${v.notes ?? null},
        access_instructions = ${v.accessInstructions ?? null}, version = version + 1
      WHERE id = ${eventId}`;
    await tx`UPDATE allocations a SET period = e.period, updated_at = now()
             FROM events e WHERE e.id = a.event_id AND a.event_id = ${eventId} AND a.status <> 'released'`;
    await assertNoBulkOverbooking(tx, eventId);
    await audit(tx, actor, "event", eventId, "update", "Updated event details");
  }, sql);
}

/**
 * Check that no bulk pool touched by this event is over capacity at any instant.
 * Uses the peak-demand sweep in SQL.
 */
export async function assertNoBulkOverbooking(tx: Tx, eventId: string) {
  const bad = await tx<{ product_id: string; pool_location_id: string; peak: number; capacity: number }[]>`
    WITH pools AS (
      SELECT DISTINCT a.product_id, a.pool_location_id FROM allocations a
      WHERE a.event_id = ${eventId} AND a.status <> 'released' AND a.asset_id IS NULL
    ), pts AS (
      SELECT a.product_id, a.pool_location_id, lower(a.period) AS t, a.quantity AS d
        FROM allocations a JOIN pools USING (product_id, pool_location_id) WHERE a.status <> 'released'
      UNION ALL
      SELECT a.product_id, a.pool_location_id, upper(a.period), -a.quantity
        FROM allocations a JOIN pools USING (product_id, pool_location_id) WHERE a.status <> 'released'
    ), running AS (
      SELECT product_id, pool_location_id,
             sum(d) OVER (PARTITION BY product_id, pool_location_id ORDER BY t, d ROWS UNBOUNDED PRECEDING) AS level
      FROM pts
    ), peaks AS (
      SELECT product_id, pool_location_id, max(level) AS peak FROM running GROUP BY 1, 2
    )
    SELECT pk.product_id, pk.pool_location_id, pk.peak,
           coalesce((SELECT sum(quantity) FROM stock_balances b WHERE b.product_id = pk.product_id
                     AND b.home_location_id = pk.pool_location_id AND b.state NOT IN ('quarantined','missing')), 0) AS capacity
    FROM peaks pk`;
  const over = bad.filter((b) => Number(b.peak) > Number(b.capacity));
  if (over.length)
    throw new DomainError("Those dates clash with other bookings: not enough stock for the new period.", "unavailable", over);
}

// ---------------------------------------------------------------------------
// Requirements
// ---------------------------------------------------------------------------

/** Recursively flatten a kit into product quantities (required components only unless includeOptional). */
export async function expandKit(q: Q, actor: Actor, kitId: string, times = 1, includeOptional = false) {
  const rows = await q<{ product_id: string; quantity: number; is_optional: boolean; notes: string | null }[]>`
    WITH RECURSIVE tree(kit_id, product_id, child_kit_id, mult, is_optional, notes, depth) AS (
      SELECT kc.kit_id, kc.product_id, kc.child_kit_id, kc.quantity::numeric, kc.is_optional, kc.notes, 1
      FROM kit_components kc JOIN kits k ON k.id = kc.kit_id
      WHERE kc.kit_id = ${kitId} AND k.organisation_id = ${actor.organisationId}
      UNION ALL
      SELECT kc.kit_id, kc.product_id, kc.child_kit_id, (t.mult * kc.quantity)::numeric, t.is_optional OR kc.is_optional, kc.notes, t.depth + 1
      FROM kit_components kc JOIN tree t ON kc.kit_id = t.child_kit_id
      WHERE t.depth < 10
    )
    SELECT product_id, sum(mult) AS quantity, bool_and(is_optional) AS is_optional, string_agg(notes, '; ') AS notes
    FROM tree WHERE product_id IS NOT NULL ${includeOptional ? q`` : q`AND NOT is_optional`}
    GROUP BY product_id`;
  return rows.map((r) => ({ productId: r.product_id, quantity: round3(Number(r.quantity) * times), isOptional: r.is_optional, notes: r.notes }));
}

export async function assertEditable(tx: Tx, actor: Actor, eventId: string) {
  const [e] = await tx`SELECT status FROM events WHERE id = ${eventId} AND organisation_id = ${actor.organisationId} FOR UPDATE`;
  if (!e) throw new DomainError("Event not found.", "not_found");
  if (["closed", "cancelled", "reconciliation", "returning"].includes(e.status))
    throw new DomainError("Requirements can no longer be changed for this event.", "conflict");
}

export async function addRequirement(
  actor: Actor,
  input: { eventId: string; productId: string; quantity: number; notes?: string | null },
  sql = rootSql,
) {
  if (!(input.quantity > 0)) throw new DomainError("Quantity must be greater than zero.");
  return inTransaction(async (tx) => {
    await assertEditable(tx, actor, input.eventId);
    const [p] = await tx`SELECT allows_decimal, name FROM products WHERE id = ${input.productId} AND organisation_id = ${actor.organisationId}`;
    if (!p) throw new DomainError("Product not found.", "not_found");
    if (!p.allows_decimal && !Number.isInteger(input.quantity)) throw new DomainError("Quantity must be a whole number.");
    const [r] = await tx<{ id: string }[]>`
      INSERT INTO event_requirements (event_id, product_id, quantity, source, notes, created_by)
      VALUES (${input.eventId}, ${input.productId}, ${input.quantity}, 'direct', ${input.notes ?? null}, ${actor.id}) RETURNING id`;
    // Accessories configured as 'auto' are added alongside.
    const acc = await tx<{ accessory_id: string; quantity: number; name: string }[]>`
      SELECT pa.accessory_id, pa.quantity, p.name FROM product_accessories pa JOIN products p ON p.id = pa.product_id
      WHERE pa.product_id = ${input.productId} AND pa.mode = 'auto'`;
    for (const a of acc)
      await tx`INSERT INTO event_requirements (event_id, product_id, quantity, source, source_label, application_id, created_by)
               VALUES (${input.eventId}, ${a.accessory_id}, ${round3(Number(a.quantity) * input.quantity)}, 'accessory',
                       ${"Accessory for " + a.name}, ${r.id}, ${actor.id})`;
    await audit(tx, actor, "event", input.eventId, "requirement.add", `Added ${input.quantity} × ${p.name}`);
    return r.id;
  }, sql);
}

/**
 * A kit can say where it is used and where it is kept. Adding it fills in
 * whichever of those the event doesn't have yet. The first kit on an empty list
 * also decides where kit is collected from, because nothing depends on the old
 * choice. The venue is a fact about the event, so it is never replaced.
 */
async function adoptKitSites(tx: Tx, eventId: string, kitId: string) {
  await tx`
    UPDATE events e SET
      venue_site_id = coalesce(e.venue_site_id, k.venue_site_id),
      site_id = CASE WHEN k.source_site_id IS NULL THEN e.site_id
                     WHEN e.site_id IS NULL OR (
                       NOT EXISTS (SELECT 1 FROM event_requirements r WHERE r.event_id = e.id)
                       AND NOT EXISTS (SELECT 1 FROM allocations a WHERE a.event_id = e.id AND a.status <> 'released')) THEN k.source_site_id
                     ELSE e.site_id END,
      version = version + 1
    FROM (SELECT venue_site_id, source_site_id FROM kits WHERE id = ${kitId}) k
    WHERE e.id = ${eventId} AND (k.venue_site_id IS NOT NULL OR k.source_site_id IS NOT NULL)`;
}

/** Say which of our own sites an event is held at, so its built-in kit is included. */
export async function setEventVenue(actor: Actor, eventId: string, venueSiteId: string, sql = rootSql) {
  return inTransaction(async (tx) => {
    await assertEditable(tx, actor, eventId);
    const [s] = await tx`SELECT name FROM locations WHERE id = ${venueSiteId} AND organisation_id = ${actor.organisationId} AND type = 'site'`;
    if (!s) throw new DomainError("Venue not found.", "not_found");
    await tx`UPDATE events SET venue_site_id = ${venueSiteId}, version = version + 1 WHERE id = ${eventId}`;
    await audit(tx, actor, "event", eventId, "venue", `Held at ${s.name}`);
    return s.name as string;
  }, sql);
}

/** Insert a kit (× times) as a snapshot of its current recipe. */
export async function applyKit(actor: Actor, input: { eventId: string; kitId: string; times: number }, sql = rootSql) {
  if (!(input.times > 0) || !Number.isInteger(input.times)) throw new DomainError("Kit quantity must be a whole number above zero.");
  return inTransaction(async (tx) => {
    await assertEditable(tx, actor, input.eventId);
    const [k] = await tx`SELECT name FROM kits WHERE id = ${input.kitId} AND organisation_id = ${actor.organisationId}`;
    if (!k) throw new DomainError("Kit not found.", "not_found");
    const lines = await expandKit(tx, actor, input.kitId, input.times, true);
    if (!lines.length) throw new DomainError(`${k.name} is empty. Add equipment to it on the Kits page first.`);
    await adoptKitSites(tx, input.eventId, input.kitId);
    const appId = randomUUID();
    const label = input.times > 1 ? `${k.name} ×${input.times}` : k.name;
    for (const l of lines)
      await tx`INSERT INTO event_requirements (event_id, product_id, quantity, source, source_kit_id, source_label, application_id, is_optional, notes, created_by)
               VALUES (${input.eventId}, ${l.productId}, ${l.quantity}, 'kit', ${input.kitId}, ${label}, ${appId}, ${l.isOptional}, ${l.notes}, ${actor.id})`;
    await audit(tx, actor, "event", input.eventId, "kit.apply", `Added kit ${label}`);
    return appId;
  }, sql);
}

/** Apply an event template (snapshot). Later template edits do not touch this event. */
export async function applyTemplate(actor: Actor, input: { eventId: string; templateId: string }, sql = rootSql) {
  return inTransaction(async (tx) => {
    await assertEditable(tx, actor, input.eventId);
    const [t] = await tx`SELECT name FROM event_templates WHERE id = ${input.templateId} AND organisation_id = ${actor.organisationId}`;
    if (!t) throw new DomainError("Template not found.", "not_found");
    const items = await tx<{ product_id: string | null; kit_id: string | null; quantity: number; notes: string | null; kit_name: string | null }[]>`
      SELECT i.product_id, i.kit_id, i.quantity, i.notes, k.name AS kit_name
      FROM event_template_items i LEFT JOIN kits k ON k.id = i.kit_id
      WHERE i.template_id = ${input.templateId} ORDER BY i.sort_order`;
    const appId = randomUUID();
    for (const it of items) {
      if (it.product_id) {
        await tx`INSERT INTO event_requirements (event_id, product_id, quantity, source, source_template_id, source_label, application_id, notes, created_by)
                 VALUES (${input.eventId}, ${it.product_id}, ${it.quantity}, 'template', ${input.templateId}, ${t.name}, ${appId}, ${it.notes}, ${actor.id})`;
      } else if (it.kit_id) {
        await adoptKitSites(tx, input.eventId, it.kit_id);
        const lines = await expandKit(tx, actor, it.kit_id, Number(it.quantity), true);
        const label = `${t.name} › ${it.kit_name}${Number(it.quantity) > 1 ? " ×" + it.quantity : ""}`;
        for (const l of lines)
          await tx`INSERT INTO event_requirements (event_id, product_id, quantity, source, source_kit_id, source_template_id, source_label, application_id, is_optional, notes, created_by)
                   VALUES (${input.eventId}, ${l.productId}, ${l.quantity}, 'template', ${it.kit_id}, ${input.templateId}, ${label}, ${appId}, ${l.isOptional}, ${l.notes}, ${actor.id})`;
      }
    }
    await audit(tx, actor, "event", input.eventId, "template.apply", `Applied template ${t.name}`);
    return appId;
  }, sql);
}

/**
 * Let go of reservations (not picked yet) beyond what the event still needs, for these products.
 */
async function releaseExcess(tx: Tx, eventId: string, productIds: string[]) {
  const over = await tx<{ product_id: string; excess: number }[]>`
    SELECT a.product_id, sum(a.quantity) - coalesce((SELECT sum(quantity) FROM event_requirements r
             WHERE r.event_id = ${eventId} AND r.product_id = a.product_id AND NOT r.is_optional), 0) AS excess
    FROM allocations a WHERE a.event_id = ${eventId} AND a.status <> 'released' AND a.product_id = ANY(${productIds}::uuid[])
    GROUP BY a.product_id`;
  for (const o of over) {
    let excess = round3(Number(o.excess));
    if (excess <= 0) continue;
    const rows = await tx<{ id: string; quantity: number; qty_picked: number }[]>`SELECT id, quantity, qty_picked FROM allocations
      WHERE event_id = ${eventId} AND product_id = ${o.product_id} AND status <> 'released' ORDER BY qty_picked, created_at DESC FOR UPDATE`;
    for (const a of rows) {
      if (excess <= 0) break;
      const drop = round3(Math.min(excess, Number(a.quantity) - Number(a.qty_picked)));
      if (drop <= 0) continue;
      if (drop === Number(a.quantity)) await tx`UPDATE allocations SET status = 'released', updated_at = now(), version = version + 1 WHERE id = ${a.id}`;
      else await tx`UPDATE allocations SET quantity = ${round3(Number(a.quantity) - drop)}, updated_at = now(), version = version + 1 WHERE id = ${a.id}`;
      excess = round3(excess - drop);
    }
  }
}

/**
 * Change how many of one line are needed. Fewer: reservations beyond the new need are
 * let go. More: if this event already has kit reserved, the extra is reserved too, so
 * tapping down and up again leaves the event as it was. Kit already picked is never
 * touched. Accessories added with the line ("always add") change in proportion.
 */
export async function setRequirementQuantity(actor: Actor, input: { eventId: string; requirementId: string; quantity: number }, sql = rootSql) {
  const qty = round3(input.quantity);
  if (!Number.isFinite(qty) || !(qty > 0)) throw new DomainError("Quantity must be greater than zero.");
  const change = await inTransaction(async (tx) => {
    await assertEditable(tx, actor, input.eventId);
    const [r] = await tx`SELECT r.product_id, r.quantity, r.is_optional, p.name, p.allows_decimal FROM event_requirements r JOIN products p ON p.id = r.product_id
                         WHERE r.id = ${input.requirementId} AND r.event_id = ${input.eventId}`;
    if (!r) throw new DomainError("That line is no longer on the kit list. Reload the page.", "stale");
    if (!r.allows_decimal && !Number.isInteger(qty)) throw new DomainError(`${r.name} is counted in whole units.`);
    const old = Number(r.quantity);
    if (old === qty) return null;
    await tx`UPDATE event_requirements SET quantity = ${qty} WHERE id = ${input.requirementId}`;
    const acc = await tx<{ product_id: string }[]>`
      UPDATE event_requirements a SET quantity = CASE WHEN p.allows_decimal THEN round(a.quantity * ${qty}::numeric / ${old}::numeric, 3) ELSE ceil(round(a.quantity * ${qty}::numeric / ${old}::numeric, 3)) END
      FROM products p WHERE p.id = a.product_id AND a.event_id = ${input.eventId} AND a.source = 'accessory' AND a.application_id = ${input.requirementId}
      RETURNING a.product_id`;
    const productIds = [r.product_id as string, ...acc.map((x) => x.product_id)];
    await releaseExcess(tx, input.eventId, productIds);
    await audit(tx, actor, "event", input.eventId, "requirement.quantity", `Changed ${r.name} from ${old} to ${qty}`);
    const [live] = await tx`SELECT 1 FROM allocations WHERE event_id = ${input.eventId} AND status <> 'released' LIMIT 1`;
    const [e] = await tx`SELECT status FROM events WHERE id = ${input.eventId}`;
    return { productIds, reserve: qty > old && !r.is_optional && (!!live || e.status !== "draft") };
  }, sql);
  if (!change) return { short: 0, spare: 0 };
  if (change.reserve) await autoAllocate(actor, input.eventId, sql, change.productIds);
  const line = (await requirementStatus(sql, actor, input.eventId)).find((s) => s.productId === change.productIds[0]);
  return {
    short: change.reserve ? line?.shortage ?? 0 : 0,
    /** Picked already, beyond what is now needed. */
    spare: line ? round3(Math.max(0, line.allocated - line.required)) : 0,
  };
}

/**
 * Remove requirement rows (one, or a whole kit or template) and let go of what was
 * reserved for them and hasn't been picked.
 */
export async function removeRequirement(actor: Actor, input: { eventId: string; requirementId?: string; applicationId?: string }, sql = rootSql) {
  return inTransaction(async (tx) => {
    await assertEditable(tx, actor, input.eventId);
    // Requirements are planning data (not history), so removal is a real delete, audited.
    const removed = await tx`DELETE FROM event_requirements WHERE event_id = ${input.eventId}
      AND (id = ${input.requirementId ?? null} OR application_id = ${input.applicationId ?? null}) RETURNING product_id, quantity, source_label`;
    await audit(tx, actor, "event", input.eventId, "requirement.remove", `Removed ${removed.length} requirement line(s)`, removed);
    await releaseExcess(tx, input.eventId, [...new Set(removed.map((r) => r.product_id as string))]);
  }, sql);
}

// ---------------------------------------------------------------------------
// Lifecycle
// ---------------------------------------------------------------------------

/**
 * Confirm an event: allocate from the preferred site, then refuse confirmation
 * if shortages remain unless an authorised user explicitly acknowledges them.
 */
export async function confirmEvent(
  actor: Actor,
  eventId: string,
  opts: { acknowledgeShortages?: string; canOverride?: boolean } = {},
  sql = rootSql,
) {
  await autoAllocate(actor, eventId, sql);
  const status = await requirementStatus(sql, actor, eventId);
  const short = status.filter((s) => s.shortage > 0);
  if (short.length && !opts.acknowledgeShortages)
    return { confirmed: false as const, shortages: short };
  if (short.length && !opts.canOverride)
    throw new DomainError("Only an authorised user can confirm an event with shortages.", "forbidden");
  await inTransaction(async (tx) => {
    const [e] = await tx`SELECT status FROM events WHERE id = ${eventId} AND organisation_id = ${actor.organisationId} FOR UPDATE`;
    if (!e) throw new DomainError("Event not found.", "not_found");
    if (!["draft", "requirements_ready", "confirmed"].includes(e.status))
      throw new DomainError("This event is already past confirmation.", "conflict");
    await tx`UPDATE events SET status = 'confirmed', version = version + 1,
             shortage_acknowledged_by = ${short.length ? actor.id : null},
             shortage_acknowledged_at = ${short.length ? new Date() : null},
             shortage_acknowledgement = ${short.length ? opts.acknowledgeShortages! : null}
             WHERE id = ${eventId}`;
    await audit(tx, actor, "event", eventId, "confirm",
      short.length ? `Confirmed with ${short.length} shortage(s): ${opts.acknowledgeShortages}` : "Confirmed and reserved");
  }, sql);
  return { confirmed: true as const, shortages: short };
}

/**
 * Cancel: releases allocations that have not been picked. Anything picked or
 * dispatched stays allocated so it must still be returned and put away.
 */
export async function cancelEvent(actor: Actor, eventId: string, reason: string, sql = rootSql) {
  if (!reason?.trim()) throw new DomainError("Give a reason for cancelling.");
  return inTransaction(async (tx) => {
    const [e] = await tx`SELECT status FROM events WHERE id = ${eventId} AND organisation_id = ${actor.organisationId} FOR UPDATE`;
    if (!e) throw new DomainError("Event not found.", "not_found");
    if (e.status === "closed") throw new DomainError("Closed events cannot be cancelled.", "conflict");
    const released = await tx`UPDATE allocations SET status = 'released', updated_at = now(), version = version + 1
      WHERE event_id = ${eventId} AND status <> 'released' AND qty_picked = 0 RETURNING id`;
    const [outstanding] = await tx<{ n: number }[]>`
      SELECT (SELECT count(*) FROM allocations WHERE event_id = ${eventId} AND status <> 'released')::int
           + (SELECT count(*) FROM event_extras WHERE event_id = ${eventId} AND status IN ('picked','sent','missing'))::int AS n`;
    await tx`UPDATE events SET status = 'cancelled', version = version + 1 WHERE id = ${eventId}`;
    await audit(tx, actor, "event", eventId, "cancel", `Cancelled: ${reason}. Released ${released.length}; ${outstanding.n} still to return.`);
    return { released: released.length, outstanding: outstanding.n };
  }, sql);
}

/**
 * Duplicate planning info + requirements to new dates. Never copies
 * allocations, checklists, movements, returns or issues.
 */
export async function duplicateEvent(
  actor: Actor,
  sourceId: string,
  dates: { prepStart: Date; startAt: Date; endAt: Date; returnDue: Date; dispatchAt?: Date | null; name?: string },
  sql = rootSql,
) {
  const [src] = await sql`SELECT * FROM events WHERE id = ${sourceId} AND organisation_id = ${actor.organisationId}`;
  if (!src) throw new DomainError("Event not found.", "not_found");
  const newId = await createEvent(actor, {
    name: dates.name ?? src.name,
    eventType: src.event_type,
    description: src.description,
    siteId: src.site_id,
    venueSiteId: src.venue_site_id,
    venue: src.venue,
    department: src.department,
    leaderName: src.leader_name,
    prepStart: dates.prepStart,
    dispatchAt: dates.dispatchAt ?? null,
    startAt: dates.startAt,
    endAt: dates.endAt,
    returnDue: dates.returnDue,
    turnaroundMinutes: src.turnaround_minutes,
    notes: src.notes,
    accessInstructions: src.access_instructions,
    isDemo: src.is_demo,
  }, sql);
  await sql`UPDATE events SET duplicated_from_id = ${sourceId} WHERE id = ${newId}`;
  await sql`INSERT INTO event_requirements (event_id, product_id, quantity, source, source_kit_id, source_template_id, source_label, application_id, is_optional, notes, created_by)
            SELECT ${newId}, product_id, quantity, source, source_kit_id, source_template_id, source_label, application_id, is_optional, notes, ${actor.id}
            FROM event_requirements WHERE event_id = ${sourceId}`;
  await sql`INSERT INTO event_extras (organisation_id, event_id, name, quantity, location_id, location_text, created_by)
            SELECT organisation_id, ${newId}, name, quantity, location_id, location_text, ${actor.id}
            FROM event_extras WHERE event_id = ${sourceId} ORDER BY created_at`;
  return newId;
}
