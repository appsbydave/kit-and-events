"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { londonLocalToDate } from "@/lib/format";
import { runAction, num, str, type ActionResult } from "@/server/action";
import { can } from "@/server/auth/session";
import { requireSitePermission, sitesOf } from "@/server/auth/site-access";
import { sql } from "@/server/db";
import { DomainError } from "@/server/errors";
import {
  addRequirement, applyKit, applyTemplate, cancelEvent, confirmEvent, createEvent, duplicateEvent, removeRequirement, setEventVenue, setRequirementQuantity, updateEvent,
} from "@/server/services/events";
import { addExtra, removeExtra, updateExtra } from "@/server/services/extras";
import { autoAllocate, releaseAllocation, reserveAsset, reserveBulk } from "@/server/services/reservations";

const dt = (fd: FormData, k: string) => {
  const v = str(fd, k);
  return v ? londonLocalToDate(v) : null;
};

const eventFromForm = (fd: FormData) => ({
  name: str(fd, "name"),
  eventType: str(fd, "eventType"),
  description: str(fd, "description"),
  siteId: str(fd, "siteId"),
  venueSiteId: str(fd, "venueSiteId"),
  venue: str(fd, "venue"),
  department: str(fd, "department"),
  leaderName: str(fd, "leaderName"),
  prepStart: dt(fd, "prepStart"),
  dispatchAt: dt(fd, "dispatchAt"),
  startAt: dt(fd, "startAt"),
  endAt: dt(fd, "endAt"),
  returnDue: dt(fd, "returnDue"),
  turnaroundMinutes: num(fd, "turnaroundMinutes") ?? 60,
  notes: str(fd, "notes"),
  accessInstructions: str(fd, "accessInstructions"),
});

export async function createEventAction(_p: ActionResult | null, fd: FormData) {
  let id: string | undefined;
  const r = await runAction(async () => {
    const v = eventFromForm(fd);
    const u = await requireSitePermission("events.manage", { sites: [v.siteId, v.venueSiteId] });
    // Check the template first so a bad choice can't leave a half-made event behind.
    const templateId = str(fd, "templateId");
    if (templateId) {
      const [t] = await sql`SELECT 1 FROM event_templates WHERE id = ${templateId} AND organisation_id = ${u.organisationId} AND NOT is_archived`;
      if (!t) throw new DomainError("That template is no longer available. Choose another or start without one.");
    }
    id = await createEvent(u, v);
    if (templateId) await applyTemplate(u, { eventId: id, templateId });
  });
  if (r.ok && id) redirect(`/events/${id}?tab=kit`);
  return r;
}

export async function updateEventAction(_p: ActionResult | null, fd: FormData) {
  return runAction(async () => {
    const id = String(fd.get("id"));
    const v = eventFromForm(fd);
    // Both as it is now and as it will be, so nobody can hand an event to a site they don't cover.
    const u = await requireSitePermission("events.manage", { event: id }, { sites: [v.siteId, v.venueSiteId] });
    await updateEvent(u, id, Number(fd.get("version")), v);
    revalidatePath(`/events/${id}`);
    return { message: "Event updated and reservations rechecked" };
  });
}

const done = (eventId: string, message: string) => {
  revalidatePath(`/events/${eventId}`);
  return { message };
};

export async function addRequirementAction(_p: ActionResult | null, fd: FormData) {
  return runAction(async () => {
    const u = await requireSitePermission("events.manage", { event: fd.get("eventId") });
    const eventId = String(fd.get("eventId"));
    const kind = String(fd.get("kind"));
    const ref = str(fd, "ref");
    if (!ref) throw new DomainError("Choose something to add.");
    const qty = num(fd, "quantity") ?? 1;
    if (kind === "kit") await applyKit(u, { eventId, kitId: ref, times: qty });
    else if (kind === "template") await applyTemplate(u, { eventId, templateId: ref });
    else await addRequirement(u, { eventId, productId: ref, quantity: qty, notes: str(fd, "notes") });
    return done(eventId, "Added to kit list");
  });
}

export async function setVenueAction(_p: ActionResult | null, fd: FormData) {
  return runAction(async () => {
    const u = await requireSitePermission("events.manage", { event: fd.get("eventId") });
    const eventId = String(fd.get("eventId"));
    const venue = str(fd, "venueSiteId");
    if (!venue) throw new DomainError("Choose a venue.");
    return done(eventId, `Held at ${await setEventVenue(u, eventId, venue)}`);
  });
}

export async function setQuantityAction(_p: ActionResult | null, fd: FormData): Promise<ActionResult> {
  return runAction(async () => {
    const u = await requireSitePermission("events.manage", { event: fd.get("eventId") });
    const eventId = String(fd.get("eventId"));
    const r = await setRequirementQuantity(u, { eventId, requirementId: String(fd.get("requirementId")), quantity: num(fd, "quantity") ?? 0 });
    return done(eventId, r.short ? `Saved, but ${r.short} can't be reserved` : r.spare ? `Saved. ${r.spare} more already picked: put back what you don't need` : "Saved");
  });
}

export async function removeRequirementAction(_p: ActionResult | null, fd: FormData) {
  return runAction(async () => {
    const u = await requireSitePermission("events.manage", { event: fd.get("eventId") });
    const eventId = String(fd.get("eventId"));
    await removeRequirement(u, { eventId, requirementId: str(fd, "requirementId") ?? undefined, applicationId: str(fd, "applicationId") ?? undefined });
    return done(eventId, "Removed");
  });
}

const extraFromForm = (fd: FormData) => ({ eventId: String(fd.get("eventId")), name: str(fd, "name") ?? "", quantity: num(fd, "quantity") ?? 1, place: str(fd, "place") });

export async function addExtraAction(_p: ActionResult | null, fd: FormData) {
  return runAction(async () => {
    const u = await requireSitePermission("events.manage", { event: fd.get("eventId") });
    const v = extraFromForm(fd);
    await addExtra(u, v);
    return done(v.eventId, `${v.name} added`);
  });
}

export async function updateExtraAction(_p: ActionResult | null, fd: FormData) {
  return runAction(async () => {
    const u = await requireSitePermission("events.manage", { event: fd.get("eventId") });
    const v = extraFromForm(fd);
    await updateExtra(u, { ...v, extraId: String(fd.get("extraId")) });
    return done(v.eventId, "Saved");
  });
}

export async function removeExtraAction(_p: ActionResult | null, fd: FormData) {
  return runAction(async () => {
    const u = await requireSitePermission("events.manage", { event: fd.get("eventId") });
    const eventId = String(fd.get("eventId"));
    await removeExtra(u, { eventId, extraId: String(fd.get("extraId")) });
    return done(eventId, "Removed");
  });
}

export async function autoAllocateAction(_p: ActionResult | null, fd: FormData) {
  return runAction(async () => {
    const u = await requireSitePermission("reservations.manage", { event: fd.get("eventId") });
    const eventId = String(fd.get("eventId"));
    const r = await autoAllocate(u, eventId);
    const short = r.reduce((a, x) => a + x.shortage, 0);
    return done(eventId, short ? `Reserved what was available; ${short} still short` : "All requirements reserved");
  });
}

export async function reservePoolAction(_p: ActionResult | null, fd: FormData) {
  return runAction(async () => {
    const u = await requireSitePermission("reservations.manage", { event: fd.get("eventId") });
    const eventId = String(fd.get("eventId"));
    if (fd.get("confirmOtherSite") !== "on" && fd.get("otherSite") === "1")
      throw new DomainError("Tick to confirm collecting from another site.");
    const assetId = str(fd, "assetId");
    if (assetId) await reserveAsset(u, { eventId, assetId });
    else
      await reserveBulk(u, { eventId, productId: String(fd.get("productId")), poolLocationId: String(fd.get("poolLocationId")), quantity: num(fd, "quantity") ?? 0 });
    return done(eventId, "Reserved");
  });
}

export async function releaseAllocationAction(_p: ActionResult | null, fd: FormData) {
  return runAction(async () => {
    const u = await requireSitePermission("reservations.manage", { allocation: fd.get("allocationId") });
    const eventId = String(fd.get("eventId"));
    await releaseAllocation(u, String(fd.get("allocationId")));
    return done(eventId, "Reservation released");
  });
}

export async function confirmEventAction(_p: ActionResult | null, fd: FormData) {
  return runAction(async () => {
    const u = await requireSitePermission("events.manage", { event: fd.get("eventId") });
    const eventId = String(fd.get("eventId"));
    const ack = str(fd, "acknowledgement");
    const r = await confirmEvent(u, eventId, { acknowledgeShortages: ack ?? undefined, canOverride: can(u, "reservations.override_shortage", await sitesOf(u.organisationId, { event: eventId })) });
    // Available stock may have been reserved even when confirmation is refused, so always refresh.
    revalidatePath(`/events/${eventId}`);
    if (!r.confirmed)
      throw new DomainError(`Not confirmed. Everything available from the event's site is now reserved, but ${r.shortages.length} line(s) are still short. Resolve them, or record an acknowledgement to confirm anyway.`);
    return done(eventId, r.shortages.length ? "Confirmed with acknowledged shortages" : "Confirmed and reserved");
  });
}

export async function cancelEventAction(_p: ActionResult | null, fd: FormData) {
  return runAction(async () => {
    const u = await requireSitePermission("events.manage", { event: fd.get("eventId") });
    const eventId = String(fd.get("eventId"));
    const r = await cancelEvent(u, eventId, str(fd, "reason") ?? "");
    return done(eventId, `Cancelled. ${r.released} reservation(s) released${r.outstanding ? `; ${r.outstanding} line(s) must still be returned` : ""}.`);
  });
}

export async function duplicateEventAction(_p: ActionResult | null, fd: FormData) {
  let id: string | undefined;
  const r = await runAction(async () => {
    const u = await requireSitePermission("events.manage", { event: fd.get("eventId") });
    const need = (k: string) => { const v = dt(fd, k); if (!v) throw new DomainError("Fill in all the new dates."); return v; };
    id = await duplicateEvent(u, String(fd.get("eventId")), {
      name: str(fd, "name") ?? undefined, prepStart: need("prepStart"), startAt: need("startAt"), endAt: need("endAt"), returnDue: need("returnDue"),
    });
  });
  if (r.ok && id) redirect(`/events/${id}?tab=kit`);
  return r;
}
