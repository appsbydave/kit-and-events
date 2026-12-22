import { z } from "zod";
import { sql as rootSql } from "@/server/db";
import { DomainError } from "@/server/errors";
import { round3 } from "./availability-core";
import { expandKit } from "./events";
import { inTransaction, type Actor, type Tx } from "./inventory";
import { audit, poolAvailability, type Period } from "./reservations";

/*
 * Kits and event templates are RECIPES. Applying one to an event copies a
 * snapshot into event_requirements, so editing a kit or template here never
 * changes events that already used it (see DECISIONS D-008).
 */

type Q = Tx | typeof rootSql;

/** Whole copies that fit, tolerant of 3-dp rounding (e.g. 2.9999 → 3). */
const floorQty = (n: number) => (Number.isFinite(n) ? Math.max(0, Math.floor(round3(n))) : 0);

const optText = z.string().trim().nullable().transform((v) => (v ? v : null));

export const kitSchema = z.object({
  name: z.string().trim().min(1, "Enter a kit name").max(120),
  code: optText,
  description: optText,
  handlingInstructions: optText,
  /** Offered as a one-tap button on every event's kit list. */
  isStandard: z.boolean().default(false),
  venueSiteId: z.string().uuid().nullable().default(null),
  sourceSiteId: z.string().uuid().nullable().default(null),
});

export const templateSchema = z.object({
  name: z.string().trim().min(1, "Enter a template name").max(120),
  eventType: optText,
  description: optText,
  defaultDurationMinutes: z.number().int().positive("Duration must be above zero").nullable(),
  defaultPrepMinutes: z.number().int().min(0, "Preparation time can't be negative").default(0),
  defaultReturnMinutes: z.number().int().min(0, "Return time can't be negative").default(0),
});

const positiveQty = (q: number) => {
  if (!Number.isFinite(q) || !(q > 0)) throw new DomainError("Quantity must be greater than zero.");
  return round3(q);
};

async function lockKit(tx: Tx, actor: Actor, kitId: string) {
  const [k] = await tx`SELECT * FROM kits WHERE id = ${kitId} AND organisation_id = ${actor.organisationId} FOR UPDATE`;
  if (!k) throw new DomainError("Kit not found.", "not_found");
  return k;
}

async function checkSites(tx: Tx, actor: Actor, ids: (string | null)[]) {
  for (const id of ids) {
    if (!id) continue;
    const [s] = await tx`SELECT 1 FROM locations WHERE id = ${id} AND organisation_id = ${actor.organisationId} AND type = 'site'`;
    if (!s) throw new DomainError("Venue not found.", "not_found");
  }
}

async function lockTemplate(tx: Tx, actor: Actor, templateId: string) {
  const [t] = await tx`SELECT * FROM event_templates WHERE id = ${templateId} AND organisation_id = ${actor.organisationId} FOR UPDATE`;
  if (!t) throw new DomainError("Template not found.", "not_found");
  return t;
}

async function checkProductQty(tx: Tx, actor: Actor, productId: string, qty: number) {
  const [p] = await tx`SELECT name, allows_decimal, is_archived FROM products WHERE id = ${productId} AND organisation_id = ${actor.organisationId}`;
  if (!p) throw new DomainError("Equipment not found.", "not_found");
  if (p.is_archived) throw new DomainError(`${p.name} is archived and can't be added.`, "conflict");
  if (!p.allows_decimal && !Number.isInteger(qty)) throw new DomainError(`${p.name} is counted in whole units.`);
  return p.name as string;
}

// ---------------------------------------------------------------------------
// Kits
// ---------------------------------------------------------------------------

export async function createKit(actor: Actor, raw: unknown, sql = rootSql) {
  const v = kitSchema.parse(raw);
  return inTransaction(async (tx) => {
    await checkSites(tx, actor, [v.venueSiteId, v.sourceSiteId]);
    const [k] = await tx<{ id: string }[]>`
      INSERT INTO kits (organisation_id, name, code, description, handling_instructions, is_standard, venue_site_id, source_site_id)
      VALUES (${actor.organisationId}, ${v.name}, ${v.code}, ${v.description}, ${v.handlingInstructions}, ${v.isStandard}, ${v.venueSiteId}, ${v.sourceSiteId}) RETURNING id`;
    await audit(tx, actor, "kit", k.id, "create", `Created kit ${v.name}`);
    return k.id;
  }, sql);
}

export async function updateKit(actor: Actor, kitId: string, expectedVersion: number, raw: unknown, sql = rootSql) {
  const v = kitSchema.parse(raw);
  return inTransaction(async (tx) => {
    const k = await lockKit(tx, actor, kitId);
    if (k.version !== expectedVersion) throw new DomainError("Someone else changed this kit. Reload to see their changes.", "stale");
    await checkSites(tx, actor, [v.venueSiteId, v.sourceSiteId]);
    await tx`UPDATE kits SET name = ${v.name}, code = ${v.code}, description = ${v.description},
             is_standard = ${v.isStandard}, venue_site_id = ${v.venueSiteId}, source_site_id = ${v.sourceSiteId},
             handling_instructions = ${v.handlingInstructions}, version = version + 1, updated_at = now() WHERE id = ${kitId}`;
    await audit(tx, actor, "kit", kitId, "update", `Edited kit ${v.name}`);
  }, sql);
}

/** Archive hides a kit from pickers. Events that used it keep their snapshot. */
export async function setKitArchived(actor: Actor, kitId: string, archived: boolean, sql = rootSql) {
  return inTransaction(async (tx) => {
    const k = await lockKit(tx, actor, kitId);
    if (archived) {
      const [{ n }] = await tx`SELECT count(*)::int AS n FROM kit_components kc JOIN kits p ON p.id = kc.kit_id
                               WHERE kc.child_kit_id = ${kitId} AND NOT p.is_archived`;
      if (n > 0) throw new DomainError(`This kit is inside ${n} other active kit(s). Remove it from them first.`, "conflict");
    }
    await tx`UPDATE kits SET is_archived = ${archived}, version = version + 1, updated_at = now() WHERE id = ${kitId}`;
    await audit(tx, actor, "kit", kitId, archived ? "archive" : "restore", `${archived ? "Archived" : "Restored"} kit ${k.name}`);
  }, sql);
}

export async function duplicateKit(actor: Actor, kitId: string, newName: string, sql = rootSql) {
  const name = newName.trim();
  if (!name) throw new DomainError("Enter a name for the copy.");
  return inTransaction(async (tx) => {
    const k = await lockKit(tx, actor, kitId);
    const [n] = await tx<{ id: string }[]>`
      INSERT INTO kits (organisation_id, name, description, handling_instructions, venue_site_id, source_site_id)
      VALUES (${actor.organisationId}, ${name}, ${k.description}, ${k.handling_instructions}, ${k.venue_site_id}, ${k.source_site_id}) RETURNING id`;
    const comps = await tx`SELECT * FROM kit_components WHERE kit_id = ${kitId} ORDER BY sort_order`;
    for (const c of comps) {
      const [nc] = await tx<{ id: string }[]>`
        INSERT INTO kit_components (kit_id, product_id, child_kit_id, quantity, is_optional, notes, sort_order)
        VALUES (${n.id}, ${c.product_id}, ${c.child_kit_id}, ${c.quantity}, ${c.is_optional}, ${c.notes}, ${c.sort_order}) RETURNING id`;
      await tx`INSERT INTO kit_component_substitutes (component_id, product_id)
               SELECT ${nc.id}, product_id FROM kit_component_substitutes WHERE component_id = ${c.id}`;
    }
    await audit(tx, actor, "kit", n.id, "create", `Copied from kit ${k.name}`);
    return n.id;
  }, sql);
}

export async function addKitComponent(
  actor: Actor,
  input: { kitId: string; productId?: string | null; childKitId?: string | null; quantity: number; isOptional?: boolean; notes?: string | null },
  sql = rootSql,
) {
  const qty = positiveQty(input.quantity);
  if (!input.productId === !input.childKitId) throw new DomainError("Choose either an item or a kit to add.");
  return inTransaction(async (tx) => {
    const k = await lockKit(tx, actor, input.kitId);
    let label: string;
    if (input.productId) label = await checkProductQty(tx, actor, input.productId, qty);
    else {
      if (!Number.isInteger(qty)) throw new DomainError("Kits are added in whole numbers.");
      if (input.childKitId === input.kitId) throw new DomainError("A kit can't contain itself.");
      const [c] = await tx`SELECT name, is_archived FROM kits WHERE id = ${input.childKitId!} AND organisation_id = ${actor.organisationId}`;
      if (!c) throw new DomainError("Kit not found.", "not_found");
      if (c.is_archived) throw new DomainError(`${c.name} is archived and can't be added.`, "conflict");
      label = `kit ${c.name}`;
    }
    const [{ next }] = await tx`SELECT coalesce(max(sort_order), 0) + 1 AS next FROM kit_components WHERE kit_id = ${input.kitId}`;
    // The kit_components trigger rejects nested-kit loops.
    const [r] = await tx<{ id: string }[]>`
      INSERT INTO kit_components (kit_id, product_id, child_kit_id, quantity, is_optional, notes, sort_order)
      VALUES (${input.kitId}, ${input.productId ?? null}, ${input.childKitId ?? null}, ${qty}, ${input.isOptional ?? false},
              ${input.notes?.trim() || null}, ${next}) RETURNING id`;
    await tx`UPDATE kits SET version = version + 1, updated_at = now() WHERE id = ${input.kitId}`;
    await audit(tx, actor, "kit", input.kitId, "component.add", `Added ${qty} × ${label} to ${k.name}`);
    return r.id;
  }, sql);
}

export async function updateKitComponent(
  actor: Actor,
  input: { componentId: string; quantity: number; isOptional: boolean; notes?: string | null },
  sql = rootSql,
) {
  const qty = positiveQty(input.quantity);
  return inTransaction(async (tx) => {
    const [c] = await tx`SELECT kc.* FROM kit_components kc JOIN kits k ON k.id = kc.kit_id
                         WHERE kc.id = ${input.componentId} AND k.organisation_id = ${actor.organisationId}`;
    if (!c) throw new DomainError("Kit line not found.", "not_found");
    const k = await lockKit(tx, actor, c.kit_id);
    if (c.product_id) await checkProductQty(tx, actor, c.product_id, qty);
    else if (!Number.isInteger(qty)) throw new DomainError("Kits are added in whole numbers.");
    await tx`UPDATE kit_components SET quantity = ${qty}, is_optional = ${input.isOptional}, notes = ${input.notes?.trim() || null}
             WHERE id = ${input.componentId}`;
    await tx`UPDATE kits SET version = version + 1, updated_at = now() WHERE id = ${c.kit_id}`;
    await audit(tx, actor, "kit", c.kit_id, "component.update", `Changed a line in ${k.name} to ${qty}${input.isOptional ? " (optional)" : ""}`);
  }, sql);
}

/** Kit recipes are planning data, so a line is really removed (and audited). Event snapshots are untouched. */
export async function removeKitComponent(actor: Actor, componentId: string, sql = rootSql) {
  return inTransaction(async (tx) => {
    const [c] = await tx`SELECT kc.kit_id, kc.quantity, coalesce(p.name, 'kit ' || ck.name) AS label
                         FROM kit_components kc JOIN kits k ON k.id = kc.kit_id
                         LEFT JOIN products p ON p.id = kc.product_id LEFT JOIN kits ck ON ck.id = kc.child_kit_id
                         WHERE kc.id = ${componentId} AND k.organisation_id = ${actor.organisationId}`;
    if (!c) throw new DomainError("Kit line not found.", "not_found");
    const k = await lockKit(tx, actor, c.kit_id);
    await tx`DELETE FROM kit_components WHERE id = ${componentId}`;
    await tx`UPDATE kits SET version = version + 1, updated_at = now() WHERE id = ${c.kit_id}`;
    await audit(tx, actor, "kit", c.kit_id, "component.remove", `Removed ${Number(c.quantity)} × ${c.label} from ${k.name}`);
  }, sql);
}

/** Move a line up or down within its kit. */
export async function moveKitComponent(actor: Actor, componentId: string, direction: "up" | "down", sql = rootSql) {
  return inTransaction(async (tx) => {
    const [c] = await tx`SELECT kc.id, kc.kit_id FROM kit_components kc JOIN kits k ON k.id = kc.kit_id
                         WHERE kc.id = ${componentId} AND k.organisation_id = ${actor.organisationId}`;
    if (!c) throw new DomainError("Kit line not found.", "not_found");
    await lockKit(tx, actor, c.kit_id);
    const rows = await tx<{ id: string }[]>`SELECT id FROM kit_components WHERE kit_id = ${c.kit_id} ORDER BY sort_order, id`;
    const i = rows.findIndex((r) => r.id === componentId);
    const j = direction === "up" ? i - 1 : i + 1;
    if (j < 0 || j >= rows.length) return;
    [rows[i], rows[j]] = [rows[j], rows[i]];
    for (let n = 0; n < rows.length; n++) await tx`UPDATE kit_components SET sort_order = ${n + 1} WHERE id = ${rows[n].id}`;
  }, sql);
}

export async function setSubstitute(actor: Actor, componentId: string, productId: string, present: boolean, sql = rootSql) {
  return inTransaction(async (tx) => {
    const [c] = await tx`SELECT kc.kit_id, kc.product_id FROM kit_components kc JOIN kits k ON k.id = kc.kit_id
                         WHERE kc.id = ${componentId} AND k.organisation_id = ${actor.organisationId}`;
    if (!c) throw new DomainError("Kit line not found.", "not_found");
    if (!c.product_id) throw new DomainError("Substitutes can only be set on item lines, not nested kits.");
    if (c.product_id === productId) throw new DomainError("An item can't be its own substitute.");
    const k = await lockKit(tx, actor, c.kit_id);
    const [p] = await tx`SELECT name FROM products WHERE id = ${productId} AND organisation_id = ${actor.organisationId}`;
    if (!p) throw new DomainError("Equipment not found.", "not_found");
    if (present)
      await tx`INSERT INTO kit_component_substitutes (component_id, product_id) VALUES (${componentId}, ${productId}) ON CONFLICT DO NOTHING`;
    else await tx`DELETE FROM kit_component_substitutes WHERE component_id = ${componentId} AND product_id = ${productId}`;
    await audit(tx, actor, "kit", c.kit_id, present ? "substitute.add" : "substitute.remove",
      `${present ? "Allowed" : "Removed"} ${p.name} as a substitute in ${k.name}`);
  }, sql);
}

/**
 * How many complete copies of a kit (required lines only) are free for a
 * period, per site and overall. Each product is counted against its own
 * free stock; nested kits are flattened. Advisory only: nothing is reserved.
 */
export async function kitBuildability(q: Q, actor: Actor, kitId: string, period: Period) {
  const lines = await expandKit(q, actor, kitId, 1, false);
  const perLine = await Promise.all(
    lines.map(async (l) => {
      const pools = (await poolAvailability(q, actor, l.productId, period)).filter((p) => !p.builtIn);
      const bySite = new Map<string, { siteName: string; free: number }>();
      for (const p of pools) {
        const s = bySite.get(p.siteId) ?? { siteName: p.siteName, free: 0 };
        s.free += p.free;
        bySite.set(p.siteId, s);
      }
      const total = pools.reduce((a, p) => a + p.free, 0);
      return { ...l, total, bySite };
    }),
  );
  const sites = new Map<string, string>();
  for (const l of perLine) for (const [id, s] of l.bySite) sites.set(id, s.siteName);
  const copies = (free: (l: (typeof perLine)[number]) => number) =>
    perLine.length ? Math.min(...perLine.map((l) => floorQty(free(l) / l.quantity))) : 0;
  return {
    lines: perLine.map((l) => ({ productId: l.productId, perKit: l.quantity, free: l.total, copies: floorQty(l.total / l.quantity) })),
    overall: copies((l) => l.total),
    bySite: [...sites].map(([siteId, siteName]) => ({ siteId, siteName, copies: copies((l) => l.bySite.get(siteId)?.free ?? 0) })),
  };
}

// ---------------------------------------------------------------------------
// Event templates
// ---------------------------------------------------------------------------

export async function createTemplate(actor: Actor, raw: unknown, sql = rootSql) {
  const v = templateSchema.parse(raw);
  return inTransaction(async (tx) => {
    const [t] = await tx<{ id: string }[]>`
      INSERT INTO event_templates (organisation_id, name, event_type, description, default_duration_minutes, default_prep_minutes, default_return_minutes)
      VALUES (${actor.organisationId}, ${v.name}, ${v.eventType}, ${v.description}, ${v.defaultDurationMinutes}, ${v.defaultPrepMinutes}, ${v.defaultReturnMinutes})
      RETURNING id`;
    await audit(tx, actor, "event_template", t.id, "create", `Created template ${v.name}`);
    return t.id;
  }, sql);
}

export async function updateTemplate(actor: Actor, templateId: string, expectedVersion: number, raw: unknown, sql = rootSql) {
  const v = templateSchema.parse(raw);
  return inTransaction(async (tx) => {
    const t = await lockTemplate(tx, actor, templateId);
    if (t.version !== expectedVersion) throw new DomainError("Someone else changed this template. Reload to see their changes.", "stale");
    await tx`UPDATE event_templates SET name = ${v.name}, event_type = ${v.eventType}, description = ${v.description},
             default_duration_minutes = ${v.defaultDurationMinutes}, default_prep_minutes = ${v.defaultPrepMinutes},
             default_return_minutes = ${v.defaultReturnMinutes}, version = version + 1, updated_at = now() WHERE id = ${templateId}`;
    await audit(tx, actor, "event_template", templateId, "update", `Edited template ${v.name}`);
  }, sql);
}

export async function setTemplateArchived(actor: Actor, templateId: string, archived: boolean, sql = rootSql) {
  return inTransaction(async (tx) => {
    const t = await lockTemplate(tx, actor, templateId);
    await tx`UPDATE event_templates SET is_archived = ${archived}, version = version + 1, updated_at = now() WHERE id = ${templateId}`;
    await audit(tx, actor, "event_template", templateId, archived ? "archive" : "restore", `${archived ? "Archived" : "Restored"} template ${t.name}`);
  }, sql);
}

export async function addTemplateItem(
  actor: Actor,
  input: { templateId: string; productId?: string | null; kitId?: string | null; quantity: number; notes?: string | null },
  sql = rootSql,
) {
  const qty = positiveQty(input.quantity);
  if (!input.productId === !input.kitId) throw new DomainError("Choose either an item or a kit to add.");
  return inTransaction(async (tx) => {
    const t = await lockTemplate(tx, actor, input.templateId);
    let label: string;
    if (input.productId) label = await checkProductQty(tx, actor, input.productId, qty);
    else {
      if (!Number.isInteger(qty)) throw new DomainError("Kits are added in whole numbers.");
      const [k] = await tx`SELECT name, is_archived FROM kits WHERE id = ${input.kitId!} AND organisation_id = ${actor.organisationId}`;
      if (!k) throw new DomainError("Kit not found.", "not_found");
      if (k.is_archived) throw new DomainError(`${k.name} is archived and can't be added.`, "conflict");
      label = `kit ${k.name}`;
    }
    const [{ next }] = await tx`SELECT coalesce(max(sort_order), 0) + 1 AS next FROM event_template_items WHERE template_id = ${input.templateId}`;
    const [r] = await tx<{ id: string }[]>`
      INSERT INTO event_template_items (template_id, product_id, kit_id, quantity, notes, sort_order)
      VALUES (${input.templateId}, ${input.productId ?? null}, ${input.kitId ?? null}, ${qty}, ${input.notes?.trim() || null}, ${next}) RETURNING id`;
    await tx`UPDATE event_templates SET version = version + 1, updated_at = now() WHERE id = ${input.templateId}`;
    await audit(tx, actor, "event_template", input.templateId, "item.add", `Added ${qty} × ${label} to ${t.name}`);
    return r.id;
  }, sql);
}

export async function updateTemplateItem(actor: Actor, input: { itemId: string; quantity: number; notes?: string | null }, sql = rootSql) {
  const qty = positiveQty(input.quantity);
  return inTransaction(async (tx) => {
    const [i] = await tx`SELECT i.* FROM event_template_items i JOIN event_templates t ON t.id = i.template_id
                         WHERE i.id = ${input.itemId} AND t.organisation_id = ${actor.organisationId}`;
    if (!i) throw new DomainError("Template line not found.", "not_found");
    const t = await lockTemplate(tx, actor, i.template_id);
    if (i.product_id) await checkProductQty(tx, actor, i.product_id, qty);
    else if (!Number.isInteger(qty)) throw new DomainError("Kits are added in whole numbers.");
    await tx`UPDATE event_template_items SET quantity = ${qty}, notes = ${input.notes?.trim() || null} WHERE id = ${input.itemId}`;
    await tx`UPDATE event_templates SET version = version + 1, updated_at = now() WHERE id = ${i.template_id}`;
    await audit(tx, actor, "event_template", i.template_id, "item.update", `Changed a line in ${t.name} to ${qty}`);
  }, sql);
}

export async function removeTemplateItem(actor: Actor, itemId: string, sql = rootSql) {
  return inTransaction(async (tx) => {
    const [i] = await tx`SELECT i.template_id, i.quantity, coalesce(p.name, 'kit ' || k.name) AS label
                         FROM event_template_items i JOIN event_templates t ON t.id = i.template_id
                         LEFT JOIN products p ON p.id = i.product_id LEFT JOIN kits k ON k.id = i.kit_id
                         WHERE i.id = ${itemId} AND t.organisation_id = ${actor.organisationId}`;
    if (!i) throw new DomainError("Template line not found.", "not_found");
    const t = await lockTemplate(tx, actor, i.template_id);
    await tx`DELETE FROM event_template_items WHERE id = ${itemId}`;
    await tx`UPDATE event_templates SET version = version + 1, updated_at = now() WHERE id = ${i.template_id}`;
    await audit(tx, actor, "event_template", i.template_id, "item.remove", `Removed ${Number(i.quantity)} × ${i.label} from ${t.name}`);
  }, sql);
}

// ---------------------------------------------------------------------------
// Product accessories (e.g. a projector always needs its power lead)
// ---------------------------------------------------------------------------

export const ACCESSORY_MODES = ["auto", "suggest", "optional"] as const;

export async function setAccessory(
  actor: Actor,
  input: { productId: string; accessoryId: string; quantity: number; mode: (typeof ACCESSORY_MODES)[number] },
  sql = rootSql,
) {
  const qty = positiveQty(input.quantity);
  if (!ACCESSORY_MODES.includes(input.mode)) throw new DomainError("Choose how the accessory is added.");
  if (input.productId === input.accessoryId) throw new DomainError("An item can't be its own accessory.");
  return inTransaction(async (tx) => {
    const [p] = await tx`SELECT name FROM products WHERE id = ${input.productId} AND organisation_id = ${actor.organisationId}`;
    if (!p) throw new DomainError("Equipment not found.", "not_found");
    const accName = await checkProductQty(tx, actor, input.accessoryId, qty);
    await tx`INSERT INTO product_accessories (product_id, accessory_id, quantity, mode)
             VALUES (${input.productId}, ${input.accessoryId}, ${qty}, ${input.mode})
             ON CONFLICT (product_id, accessory_id) DO UPDATE SET quantity = EXCLUDED.quantity, mode = EXCLUDED.mode`;
    await audit(tx, actor, "product", input.productId, "accessory.set", `${accName} ×${qty} (${input.mode}) set as accessory of ${p.name}`);
  }, sql);
}

export async function removeAccessory(actor: Actor, productId: string, accessoryId: string, sql = rootSql) {
  return inTransaction(async (tx) => {
    const [r] = await tx`DELETE FROM product_accessories pa USING products p
                         WHERE pa.product_id = ${productId} AND pa.accessory_id = ${accessoryId}
                           AND p.id = pa.product_id AND p.organisation_id = ${actor.organisationId} RETURNING pa.product_id`;
    if (!r) throw new DomainError("Accessory link not found.", "not_found");
    await audit(tx, actor, "product", productId, "accessory.remove", `Removed accessory link`);
  }, sql);
}
