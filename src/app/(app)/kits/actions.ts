"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { runAction, num, str, type ActionResult } from "@/server/action";
import { requirePermission } from "@/server/auth/session";
import { requireSitePermission } from "@/server/auth/site-access";
import { DomainError } from "@/server/errors";
import { setSiteBuiltIn } from "@/server/services/built-in";
import {
  addKitComponent, addTemplateItem, createKit, createTemplate, duplicateKit, moveKitComponent, removeKitComponent,
  removeTemplateItem, setKitArchived, setSubstitute, setTemplateArchived, updateKit, updateKitComponent, updateTemplate,
  updateTemplateItem,
} from "@/server/services/kits";

const kitFromForm = (fd: FormData) => ({
  name: str(fd, "name") ?? "",
  code: str(fd, "code"),
  description: str(fd, "description"),
  handlingInstructions: str(fd, "handlingInstructions"),
  isStandard: fd.get("isStandard") === "on",
  venueSiteId: str(fd, "venueSiteId"),
  sourceSiteId: str(fd, "sourceSiteId"),
});

const hoursToMinutes = (fd: FormData, k: string) => {
  const v = num(fd, k);
  return v === null ? null : Math.round(v * 60);
};
const templateFromForm = (fd: FormData) => ({
  name: str(fd, "name") ?? "",
  eventType: str(fd, "eventType"),
  description: str(fd, "description"),
  defaultDurationMinutes: hoursToMinutes(fd, "durationHours"),
  defaultPrepMinutes: hoursToMinutes(fd, "prepHours") ?? 0,
  defaultReturnMinutes: hoursToMinutes(fd, "returnHours") ?? 0,
});

/** Picker values are "p:<product id>" or "k:<kit id>". */
function parseRef(fd: FormData) {
  const ref = str(fd, "ref") ?? "";
  const [kind, id] = ref.split(":");
  if (!id || !/^[0-9a-f-]{36}$/.test(id)) throw new DomainError("Choose an item or kit to add.");
  return kind === "k" ? { productId: null, kitId: id } : { productId: id, kitId: null };
}
const qty = (fd: FormData) => num(fd, "quantity") ?? 0;

// ----- Kits -----------------------------------------------------------------

export async function createKitAction(_p: ActionResult | null, fd: FormData) {
  let id: string | undefined;
  const r = await runAction(async () => {
    const u = await requirePermission("kits.manage");
    id = await createKit(u, kitFromForm(fd));
  });
  if (r.ok && id) redirect(`/kits/${id}`);
  return r;
}

export async function updateKitAction(_p: ActionResult | null, fd: FormData) {
  return runAction(async () => {
    const u = await requirePermission("kits.manage");
    const id = String(fd.get("kitId"));
    await updateKit(u, id, Number(fd.get("version")), kitFromForm(fd));
    revalidatePath(`/kits/${id}`);
    return { message: "Saved" };
  });
}

export async function archiveKitAction(_p: ActionResult | null, fd: FormData) {
  return runAction(async () => {
    const u = await requirePermission("kits.manage");
    const id = String(fd.get("kitId"));
    const archived = fd.get("archived") === "1";
    await setKitArchived(u, id, archived);
    revalidatePath(`/kits/${id}`);
    revalidatePath("/kits");
    return { message: archived ? "Archived" : "Restored" };
  });
}

export async function duplicateKitAction(_p: ActionResult | null, fd: FormData) {
  let id: string | undefined;
  const r = await runAction(async () => {
    const u = await requirePermission("kits.manage");
    id = await duplicateKit(u, String(fd.get("kitId")), str(fd, "name") ?? "");
  });
  if (r.ok && id) redirect(`/kits/${id}`);
  return r;
}

export async function addComponentAction(_p: ActionResult | null, fd: FormData) {
  return runAction(async () => {
    const u = await requirePermission("kits.manage");
    const kitId = String(fd.get("kitId"));
    const ref = parseRef(fd);
    await addKitComponent(u, {
      kitId, productId: ref.productId, childKitId: ref.kitId, quantity: qty(fd),
      isOptional: fd.get("isOptional") === "on", notes: str(fd, "notes"),
    });
    revalidatePath(`/kits/${kitId}`);
    return { message: "Added" };
  });
}

export async function updateComponentAction(_p: ActionResult | null, fd: FormData) {
  return runAction(async () => {
    const u = await requirePermission("kits.manage");
    await updateKitComponent(u, {
      componentId: String(fd.get("componentId")), quantity: qty(fd), isOptional: fd.get("isOptional") === "on", notes: str(fd, "notes"),
    });
    revalidatePath(`/kits/${fd.get("kitId")}`);
    return { message: "Saved" };
  });
}

export async function removeComponentAction(_p: ActionResult | null, fd: FormData) {
  return runAction(async () => {
    const u = await requirePermission("kits.manage");
    await removeKitComponent(u, String(fd.get("componentId")));
    revalidatePath(`/kits/${fd.get("kitId")}`);
    return { message: "Removed" };
  });
}

export async function moveComponentAction(_p: ActionResult | null, fd: FormData) {
  return runAction(async () => {
    const u = await requirePermission("kits.manage");
    await moveKitComponent(u, String(fd.get("componentId")), fd.get("direction") === "up" ? "up" : "down");
    revalidatePath(`/kits/${fd.get("kitId")}`);
    return { message: "Moved" };
  });
}

export async function substituteAction(_p: ActionResult | null, fd: FormData) {
  return runAction(async () => {
    const u = await requirePermission("kits.manage");
    const productId = str(fd, "productId");
    if (!productId) throw new DomainError("Choose a substitute item.");
    const present = fd.get("present") === "1";
    await setSubstitute(u, String(fd.get("componentId")), productId, present);
    revalidatePath(`/kits/${fd.get("kitId")}`);
    return { message: present ? "Substitute allowed" : "Substitute removed" };
  });
}

/** Ticked values are "<product id>:<location id>". */
export async function setBuiltInAction(_p: ActionResult | null, fd: FormData) {
  return runAction(async () => {
    const u = await requireSitePermission("kits.manage", { location: fd.get("siteId") });
    const items = fd.getAll("item").map((v) => {
      const [productId, locationId] = String(v).split(":");
      return { productId, locationId };
    });
    const r = await setSiteBuiltIn(u, String(fd.get("siteId")), items);
    revalidatePath("/kits/built-in");
    return { message: `Saved. ${r.total} ${r.total === 1 ? "item is" : "items are"} built in here` };
  });
}

// ----- Templates --------------------------------------------------------------

export async function createTemplateAction(_p: ActionResult | null, fd: FormData) {
  let id: string | undefined;
  const r = await runAction(async () => {
    const u = await requirePermission("kits.manage");
    id = await createTemplate(u, templateFromForm(fd));
  });
  if (r.ok && id) redirect(`/kits/templates/${id}`);
  return r;
}

export async function updateTemplateAction(_p: ActionResult | null, fd: FormData) {
  return runAction(async () => {
    const u = await requirePermission("kits.manage");
    const id = String(fd.get("templateId"));
    await updateTemplate(u, id, Number(fd.get("version")), templateFromForm(fd));
    revalidatePath(`/kits/templates/${id}`);
    return { message: "Saved" };
  });
}

export async function archiveTemplateAction(_p: ActionResult | null, fd: FormData) {
  return runAction(async () => {
    const u = await requirePermission("kits.manage");
    const id = String(fd.get("templateId"));
    const archived = fd.get("archived") === "1";
    await setTemplateArchived(u, id, archived);
    revalidatePath(`/kits/templates/${id}`);
    revalidatePath("/kits");
    return { message: archived ? "Archived" : "Restored" };
  });
}

export async function addTemplateItemAction(_p: ActionResult | null, fd: FormData) {
  return runAction(async () => {
    const u = await requirePermission("kits.manage");
    const templateId = String(fd.get("templateId"));
    const ref = parseRef(fd);
    await addTemplateItem(u, { templateId, productId: ref.productId, kitId: ref.kitId, quantity: qty(fd), notes: str(fd, "notes") });
    revalidatePath(`/kits/templates/${templateId}`);
    return { message: "Added" };
  });
}

export async function updateTemplateItemAction(_p: ActionResult | null, fd: FormData) {
  return runAction(async () => {
    const u = await requirePermission("kits.manage");
    await updateTemplateItem(u, { itemId: String(fd.get("itemId")), quantity: qty(fd), notes: str(fd, "notes") });
    revalidatePath(`/kits/templates/${fd.get("templateId")}`);
    return { message: "Saved" };
  });
}

export async function removeTemplateItemAction(_p: ActionResult | null, fd: FormData) {
  return runAction(async () => {
    const u = await requirePermission("kits.manage");
    await removeTemplateItem(u, String(fd.get("itemId")));
    revalidatePath(`/kits/templates/${fd.get("templateId")}`);
    return { message: "Removed" };
  });
}
