"use server";

import { revalidatePath } from "next/cache";
import { runAction, num, str, type ActionResult } from "@/server/action";
import { requirePermission } from "@/server/auth/session";
import { cancelTransfer, dispatchTransfer, planTransfer, putAwayTransfer, receiveTransfer } from "@/server/services/transfers";

const done = (message: string) => { revalidatePath("/transfers"); revalidatePath("/operations"); return { message }; };

export async function planTransferAction(_p: ActionResult | null, fd: FormData) {
  return runAction(async () => {
    const u = await requirePermission("transfers.manage");
    const [kind, rest = ""] = (str(fd, "stock") ?? "").split(":");
    const [home, current] = rest.split("|");
    const r = await planTransfer(u, {
      productId: String(fd.get("productId")), assetId: kind === "asset" ? rest : null,
      homeLocationId: kind === "pool" ? home : null, fromLocationId: kind === "pool" ? current : null, quantity: num(fd, "quantity") ?? undefined,
      toLocationId: str(fd, "toLocationId") ?? "", permanent: fd.get("permanent") === "on", requestedDate: str(fd, "requestedDate"),
      expectedArrival: str(fd, "expectedArrival"), responsibleId: str(fd, "responsibleId"), notes: str(fd, "notes"),
    });
    return done(`${r.reference} planned`);
  });
}

export async function transferStepAction(_p: ActionResult | null, fd: FormData) {
  return runAction(async () => {
    const u = await requirePermission("transfers.manage");
    const input = { transferId: String(fd.get("transferId")), idempotencyKey: str(fd, "idem") };
    const step = str(fd, "step");
    if (step === "dispatch") await dispatchTransfer(u, input);
    else if (step === "receive") await receiveTransfer(u, input);
    else if (step === "putaway") await putAwayTransfer(u, { ...input, locationId: str(fd, "locationId") });
    else await cancelTransfer(u, { ...input, reason: str(fd, "reason") ?? "" });
    return done({ dispatch: "Sent: now in transit", receive: "Received: awaiting put-away", putaway: "Put away" }[step ?? ""] ?? "Cancelled");
  });
}
