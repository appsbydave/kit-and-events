"use server";

import { revalidatePath } from "next/cache";
import { num, runAction, str, type ActionResult } from "@/server/action";
import { requireSitePermission } from "@/server/auth/site-access";
import { importEvents, updateFromPlanningCenter } from "@/server/services/planning-center";

export async function importPcoAction(_p: ActionResult | null, fd: FormData) {
  return runAction(async () => {
    const u = await requireSitePermission("events.manage", { sites: [str(fd, "siteId")] });
    const ids = fd.getAll("ids").map(String).filter(Boolean);
    const r = await importEvents(u, {
      ids, days: num(fd, "days") ?? 90, siteId: str(fd, "siteId"),
      prepMinutes: num(fd, "prepMinutes") ?? 60, returnMinutes: num(fd, "returnMinutes") ?? 60,
    });
    revalidatePath("/events");
    revalidatePath("/events/planning-center");
    const parts = [r.created.length ? `Imported ${r.created.length} event(s) as drafts` : "Nothing new imported"];
    if (r.skipped.length) parts.push(`skipped ${r.skipped.join(", ")}`);
    return { message: parts.join("; ") };
  });
}

export async function updateFromPcoAction(_p: ActionResult | null, fd: FormData) {
  return runAction(async () => {
    const u = await requireSitePermission("events.manage", { event: fd.get("eventId") });
    const id = String(fd.get("eventId"));
    await updateFromPlanningCenter(u, id);
    revalidatePath("/events/planning-center");
    revalidatePath(`/events/${id}`);
    return { message: "Updated from Planning Center" };
  });
}
