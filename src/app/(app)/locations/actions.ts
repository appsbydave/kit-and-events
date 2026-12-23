"use server";

import { revalidatePath } from "next/cache";
import { runAction, num, str, type ActionResult } from "@/server/action";
import { requireSitePermission } from "@/server/auth/site-access";
import { archiveLocation, createLocation, updateLocation } from "@/server/services/locations";

const fromForm = (fd: FormData) => ({
  name: str(fd, "name"),
  type: str(fd, "type"),
  parentId: str(fd, "parentId"),
  code: str(fd, "code"),
  description: str(fd, "description"),
  accessInstructions: str(fd, "accessInstructions"),
  sortOrder: num(fd, "sortOrder") ?? 0,
});

export async function createLocationAction(_p: ActionResult | null, fd: FormData) {
  return runAction(async () => {
    const u = await requireSitePermission("locations.manage", { location: fd.get("parentId") });
    await createLocation(u, fromForm(fd));
    revalidatePath("/locations");
    return { message: "Location added" };
  });
}

export async function updateLocationAction(_p: ActionResult | null, fd: FormData) {
  return runAction(async () => {
    const u = await requireSitePermission("locations.manage", { location: fd.get("id") }, { location: fd.get("parentId") });
    const id = String(fd.get("id"));
    await updateLocation(u, id, fromForm(fd));
    revalidatePath(`/locations`);
    return { message: "Location updated" };
  });
}

export async function archiveLocationAction(_p: ActionResult | null, fd: FormData) {
  return runAction(async () => {
    const u = await requireSitePermission("locations.manage", { location: fd.get("id") });
    await archiveLocation(u, String(fd.get("id")));
    revalidatePath(`/locations`);
    return { message: "Location archived" };
  });
}
