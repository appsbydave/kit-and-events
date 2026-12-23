"use server";

import { randomUUID } from "node:crypto";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { runAction, num, str, type ActionResult } from "@/server/action";
import { requirePermission } from "@/server/auth/session";
import { requireSitePermission } from "@/server/auth/site-access";
import { DomainError } from "@/server/errors";
import { createCategory, createProduct, updateProduct } from "@/server/services/catalogue";
import { correctBulk, intakeAsset, intakeBulk, relocate } from "@/server/services/inventory";
import { ACCESSORY_MODES, removeAccessory, setAccessory } from "@/server/services/kits";

const productFromForm = (fd: FormData) => ({
  name: str(fd, "name"),
  code: str(fd, "code"),
  trackingType: str(fd, "trackingType"),
  categoryId: str(fd, "categoryId"),
  unit: str(fd, "unit") ?? "each",
  allowsDecimal: fd.get("allowsDecimal") === "on",
  barcode: str(fd, "barcode"),
  description: str(fd, "description"),
  manufacturer: str(fd, "manufacturer"),
  model: str(fd, "model"),
  specifications: str(fd, "specifications"),
  handlingInstructions: str(fd, "handlingInstructions"),
  minStock: num(fd, "minStock"),
  replacementValue: num(fd, "replacementValue"),
  maintenanceIntervalDays: num(fd, "maintenanceIntervalDays"),
  tags: (str(fd, "tags") ?? "").split(",").map((t) => t.trim()).filter(Boolean),
  notes: str(fd, "notes"),
});

export async function createProductAction(_p: ActionResult | null, fd: FormData) {
  let id: string | undefined;
  const r = await runAction(async () => {
    const u = await requirePermission("catalogue.manage");
    id = await createProduct(u, productFromForm(fd));
  });
  if (r.ok && id) redirect(`/inventory/${id}`);
  return r;
}

export async function updateProductAction(_p: ActionResult | null, fd: FormData) {
  return runAction(async () => {
    const u = await requirePermission("catalogue.manage");
    const id = String(fd.get("id"));
    await updateProduct(u, id, Number(fd.get("version")), productFromForm(fd));
    revalidatePath(`/inventory/${id}`);
    return { message: "Saved" };
  });
}

export async function createCategoryAction(_p: ActionResult | null, fd: FormData) {
  return runAction(async () => {
    const u = await requirePermission("catalogue.manage");
    await createCategory(u, { name: str(fd, "name") ?? "", parentId: str(fd, "parentId") });
    revalidatePath("/inventory");
    return { message: "Category added" };
  });
}

/** Each form carries a one-time key so a double-click or retry can't add stock twice. */
export async function intakeAction(_p: ActionResult | null, fd: FormData) {
  return runAction(async () => {
    const u = await requireSitePermission("stock.intake", { location: fd.get("homeLocationId") });
    const productId = String(fd.get("productId"));
    const home = str(fd, "homeLocationId");
    if (!home) throw new DomainError("Choose a home location.");
    if (fd.get("kind") === "asset") {
      await intakeAsset(u, {
        productId,
        assetCode: str(fd, "assetCode") ?? "",
        serialNumber: str(fd, "serialNumber"),
        barcode: str(fd, "barcode"),
        homeLocationId: home,
        purchaseDate: str(fd, "purchaseDate"),
        purchaseValue: num(fd, "purchaseValue"),
        notes: str(fd, "notes"),
      });
    } else {
      const r = await intakeBulk(u, {
        productId,
        homeLocationId: home,
        quantity: num(fd, "quantity") ?? 0,
        reason: str(fd, "reason") ?? "New inventory",
        idempotencyKey: str(fd, "idem") ?? randomUUID(),
      });
      if (r.duplicate) return { message: "Already recorded (duplicate submission ignored)" };
    }
    revalidatePath(`/inventory/${productId}`);
    return { message: "Stock added" };
  });
}

export async function correctionAction(_p: ActionResult | null, fd: FormData) {
  return runAction(async () => {
    const u = await requireSitePermission("stock.adjust", { location: fd.get("homeLocationId") });
    const productId = String(fd.get("productId"));
    const r = await correctBulk(u, {
      productId,
      homeLocationId: String(fd.get("homeLocationId")),
      delta: num(fd, "delta") ?? 0,
      reason: str(fd, "reason") ?? "",
      idempotencyKey: str(fd, "idem") ?? randomUUID(),
    });
    revalidatePath(`/inventory/${productId}`);
    return { message: r.duplicate ? "Already recorded" : "Correction recorded" };
  });
}

export async function relocateAction(_p: ActionResult | null, fd: FormData) {
  return runAction(async () => {
    const productId = String(fd.get("productId"));
    const [srcHome, srcFrom] = (str(fd, "src") ?? "|").split("|");
    const assetId = str(fd, "assetId");
    const u = await requireSitePermission("stock.relocate", assetId ? { asset: assetId } : { location: srcFrom || srcHome }, { location: fd.get("toLocationId") });
    await relocate(u, {
      productId,
      assetId: assetId ?? undefined,
      homeLocationId: srcHome || undefined,
      fromLocationId: srcFrom || undefined,
      toLocationId: String(fd.get("toLocationId")),
      quantity: num(fd, "quantity") ?? undefined,
      reason: str(fd, "reason") ?? undefined,
      idempotencyKey: str(fd, "idem") ?? randomUUID(),
    });
    revalidatePath(`/inventory/${productId}`);
    return { message: "Moved" };
  });
}

export async function setAccessoryAction(_p: ActionResult | null, fd: FormData) {
  return runAction(async () => {
    const u = await requirePermission("catalogue.manage");
    const productId = String(fd.get("productId"));
    const accessoryId = str(fd, "accessoryId");
    if (!accessoryId) throw new DomainError("Choose an accessory.");
    const mode = (ACCESSORY_MODES as readonly string[]).includes(String(fd.get("mode"))) ? (String(fd.get("mode")) as (typeof ACCESSORY_MODES)[number]) : "auto";
    await setAccessory(u, { productId, accessoryId, quantity: num(fd, "quantity") ?? 0, mode });
    revalidatePath(`/inventory/${productId}`);
    return { message: "Accessory linked" };
  });
}

export async function removeAccessoryAction(_p: ActionResult | null, fd: FormData) {
  return runAction(async () => {
    const u = await requirePermission("catalogue.manage");
    const productId = String(fd.get("productId"));
    await removeAccessory(u, productId, String(fd.get("accessoryId")));
    revalidatePath(`/inventory/${productId}`);
    return { message: "Removed" };
  });
}
