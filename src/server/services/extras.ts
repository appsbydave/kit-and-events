/**
 * One-off items for a single event: a box of gospels, benches, flowers.
 * They are not equipment, so there is no stock, reservation or availability behind
 * them. Each line moves as a whole through the same steps as kit, and counts
 * towards the event's progress and whether it can be closed.
 */
import { sql as rootSql } from "@/server/db";
import { DomainError } from "@/server/errors";
import { assertEditable } from "./events";
import { inTransaction, type Actor, type Tx } from "./inventory";
import { eventProgress } from "./operations";
import { audit } from "./reservations";

export type ExtraStatus = "needed" | "picked" | "sent" | "back" | "used" | "missing";

export interface Extra {
  id: string; name: string; quantity: number; status: ExtraStatus;
  /** Where to collect it from, in words; null when nobody has said. */
  place: string | null;
  route_key: string;
}

export interface ExtraInput { name: string; quantity: number; place?: string | null }

export async function eventExtras(q: Tx | typeof rootSql, actor: Actor, eventId: string): Promise<Extra[]> {
  // Places that aren't in our own list come after the ones that are.
  return q<Extra[]>`
    SELECT x.id, x.name, x.quantity, x.status,
      coalesce(location_breadcrumb(x.location_id), x.location_text) AS place,
      coalesce(location_route_key(x.location_id), 'zz:' || lower(coalesce(x.location_text, 'zz'))) AS route_key
    FROM event_extras x WHERE x.event_id = ${eventId} AND x.organisation_id = ${actor.organisationId}
    ORDER BY x.created_at, x.name`;
}

function check(input: ExtraInput) {
  const name = input.name.trim();
  if (!name) throw new DomainError("Enter the item's name.");
  if (!Number.isInteger(input.quantity) || input.quantity < 1) throw new DomainError("Quantity must be a whole number above zero.");
  if (input.quantity > 100000) throw new DomainError("That quantity is too large.");
  return { name, quantity: input.quantity };
}

/** Link the place to one of our locations when the words are its full path, or a name only one location has. */
async function resolvePlace(tx: Tx, actor: Actor, place: string | null | undefined) {
  const text = place?.trim() || null;
  if (!text) return { locationId: null, text: null };
  const hits = await tx<{ id: string; full: boolean }[]>`
    SELECT id, lower(location_breadcrumb(id)) = lower(${text}) AS full FROM locations
    WHERE organisation_id = ${actor.organisationId} AND NOT is_archived
      AND (lower(name) = lower(${text}) OR lower(location_breadcrumb(id)) = lower(${text}))`;
  const full = hits.filter((h) => h.full);
  const match = full.length === 1 ? full[0] : hits.length === 1 ? hits[0] : null;
  return match ? { locationId: match.id, text: null } : { locationId: null, text };
}

export async function addExtra(actor: Actor, input: ExtraInput & { eventId: string }, sql = rootSql) {
  const v = check(input);
  return inTransaction(async (tx) => {
    await assertEditable(tx, actor, input.eventId);
    const p = await resolvePlace(tx, actor, input.place);
    const [x] = await tx<{ id: string }[]>`
      INSERT INTO event_extras (organisation_id, event_id, name, quantity, location_id, location_text, created_by)
      VALUES (${actor.organisationId}, ${input.eventId}, ${v.name}, ${v.quantity}, ${p.locationId}, ${p.text}, ${actor.id}) RETURNING id`;
    await audit(tx, actor, "event", input.eventId, "extra.add", `Added one-off item: ${v.quantity} × ${v.name}`);
    return x.id;
  }, sql);
}

async function lockExtra(tx: Tx, actor: Actor, eventId: string, extraId: string) {
  const [x] = await tx<{ name: string; quantity: number; status: ExtraStatus }[]>`
    SELECT name, quantity, status FROM event_extras
    WHERE id = ${extraId} AND event_id = ${eventId} AND organisation_id = ${actor.organisationId} FOR UPDATE`;
  if (!x) throw new DomainError("That item is no longer on the list. Reload the page.", "stale");
  return x;
}

export async function updateExtra(actor: Actor, input: ExtraInput & { eventId: string; extraId: string }, sql = rootSql) {
  const v = check(input);
  return inTransaction(async (tx) => {
    await assertEditable(tx, actor, input.eventId);
    const x = await lockExtra(tx, actor, input.eventId, input.extraId);
    if (x.status !== "needed") throw new DomainError(`${x.name} is already picked. Put it back first to change it.`, "conflict");
    const p = await resolvePlace(tx, actor, input.place);
    await tx`UPDATE event_extras SET name = ${v.name}, quantity = ${v.quantity}, location_id = ${p.locationId}, location_text = ${p.text}, updated_at = now() WHERE id = ${input.extraId}`;
    await audit(tx, actor, "event", input.eventId, "extra.update", `Changed one-off item ${x.quantity} × ${x.name} to ${v.quantity} × ${v.name}`);
  }, sql);
}

export async function removeExtra(actor: Actor, input: { eventId: string; extraId: string }, sql = rootSql) {
  return inTransaction(async (tx) => {
    await assertEditable(tx, actor, input.eventId);
    const x = await lockExtra(tx, actor, input.eventId, input.extraId);
    if (x.status !== "needed") throw new DomainError(`${x.name} is already picked. Put it back first to remove it.`, "conflict");
    await tx`DELETE FROM event_extras WHERE id = ${input.extraId}`;
    await audit(tx, actor, "event", input.eventId, "extra.remove", `Removed one-off item: ${x.quantity} × ${x.name}`);
  }, sql);
}

export type ExtraStep = "pick" | "unpick" | "send" | "back" | "used" | "missing";

const STEPS: Record<ExtraStep, { from: ExtraStatus[]; to: ExtraStatus; past: string; refused: string }> = {
  pick: { from: ["needed"], to: "picked", past: "Picked", refused: "has already left" },
  unpick: { from: ["picked"], to: "needed", past: "Put back", refused: "has already left, so return it instead" },
  send: { from: ["picked"], to: "sent", past: "Sent out", refused: "has to be picked before it can be sent out" },
  back: { from: ["sent", "missing"], to: "back", past: "Returned", refused: "isn't out at the event" },
  used: { from: ["sent"], to: "used", past: "Used up or left there", refused: "isn't out at the event" },
  missing: { from: ["sent"], to: "missing", past: "Marked missing", refused: "isn't out at the event" },
};

/** Move one line on a step. Asking for the step it is already at (a double tap) changes nothing. */
export async function moveExtra(actor: Actor, input: { eventId: string; extraId: string; step: ExtraStep; note?: string | null }, sql = rootSql) {
  const s = STEPS[input.step];
  if (!s) throw new DomainError("Unknown step.");
  const note = input.note?.trim() || null;
  if (input.step === "missing" && !note) throw new DomainError("Say what is known (where it was last seen, who had it).");
  return inTransaction(async (tx) => {
    const [e] = await tx`SELECT status FROM events WHERE id = ${input.eventId} AND organisation_id = ${actor.organisationId} FOR UPDATE`;
    if (!e) throw new DomainError("Event not found.", "not_found");
    const x = await lockExtra(tx, actor, input.eventId, input.extraId);
    if (x.status === s.to) return { duplicate: true, name: x.name };
    if (e.status === "closed") throw new DomainError("This event is closed.", "conflict");
    if (e.status === "cancelled" && (input.step === "pick" || input.step === "send"))
      throw new DomainError("This event is cancelled. Put anything already picked back instead.", "conflict");
    if (!s.from.includes(x.status)) throw new DomainError(`${x.name} ${s.refused}.`, "conflict");
    await tx`UPDATE event_extras SET status = ${s.to}, updated_at = now() WHERE id = ${input.extraId}`;
    await audit(tx, actor, "event", input.eventId, `extra.${input.step}`, `${s.past}: ${x.quantity} × ${x.name}${note ? ` (${note})` : ""}`);
    await eventProgress(tx, input.eventId);
    return { duplicate: false, name: x.name };
  }, sql);
}
