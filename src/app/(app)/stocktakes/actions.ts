"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { runAction, num, str, type ActionResult } from "@/server/action";
import { requireSitePermission } from "@/server/auth/site-access";
import { addFoundLine, cancelStocktake, reconcileLine, recordCounts, startStocktake, submitStocktake } from "@/server/services/stocktakes";

const refresh = (id: string) => { revalidatePath("/stocktakes"); revalidatePath(`/stocktakes/${id}`); };

export async function startStocktakeAction(_p: ActionResult | null, fd: FormData) {
  let id: string | null = null;
  const r = await runAction(async () => {
    const u = await requireSitePermission("stocktake.count", { location: fd.get("locationId") });
    const s = await startStocktake(u, { locationId: str(fd, "locationId") ?? "", categoryId: str(fd, "categoryId"), notes: str(fd, "notes") });
    id = s.id;
    return { message: `${s.reference} started` };
  });
  if (id) redirect(`/stocktakes/${id}`);
  return r;
}

export async function saveCountsAction(_p: ActionResult | null, fd: FormData) {
  return runAction(async () => {
    const u = await requireSitePermission("stocktake.count", { stocktake: fd.get("stocktakeId") });
    const id = String(fd.get("stocktakeId"));
    const counts: Record<string, number> = {};
    const notes: Record<string, string> = {};
    for (const [k, v] of fd.entries()) {
      if (k.startsWith("count_") && typeof v === "string" && v.trim() !== "") counts[k.slice(6)] = Number(v);
      if (k.startsWith("note_") && typeof v === "string" && v.trim() !== "") notes[k.slice(5)] = v;
    }
    const r = await recordCounts(u, { stocktakeId: id, counts, notes });
    if (fd.get("submit") === "1") await submitStocktake(u, { stocktakeId: id });
    refresh(id);
    return { message: fd.get("submit") === "1" ? "Counts submitted for checking" : `${r.changed} count(s) saved` };
  });
}

export async function addFoundAction(_p: ActionResult | null, fd: FormData) {
  return runAction(async () => {
    const u = await requireSitePermission("stocktake.count", { stocktake: fd.get("stocktakeId") });
    const id = String(fd.get("stocktakeId"));
    const locationId = str(fd, "locationId") ?? "";
    await addFoundLine(u, { stocktakeId: id, productId: str(fd, "productId") ?? "", homeLocationId: str(fd, "homeLocationId") ?? locationId, locationId, counted: num(fd, "counted") ?? 0, note: str(fd, "note") });
    refresh(id);
    return { message: "Added" };
  });
}

export async function reconcileAction(_p: ActionResult | null, fd: FormData) {
  return runAction(async () => {
    const u = await requireSitePermission("stocktake.reconcile", { stocktakeLine: fd.get("lineId") });
    await reconcileLine(u, { lineId: String(fd.get("lineId")), decision: str(fd, "decision") === "accept" ? "accept" : "adjust", note: str(fd, "note") ?? "" });
    refresh(String(fd.get("stocktakeId")));
    return { message: "Resolved" };
  });
}

export async function cancelStocktakeAction(_p: ActionResult | null, fd: FormData) {
  return runAction(async () => {
    const u = await requireSitePermission("stocktake.reconcile", { stocktake: fd.get("stocktakeId") });
    await cancelStocktake(u, { stocktakeId: String(fd.get("stocktakeId")) });
    refresh(String(fd.get("stocktakeId")));
    return { message: "Cancelled" };
  });
}
