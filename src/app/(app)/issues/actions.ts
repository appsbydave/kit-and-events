"use server";

import { randomUUID } from "node:crypto";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { runAction, num, str, type ActionResult } from "@/server/action";
import { requireSitePermission } from "@/server/auth/site-access";
import { DomainError } from "@/server/errors";
import {
  moveIssueStock, reportIssue, reportPickProblem, resolveIssue, updateIssue, RESOLUTIONS, type IssueKind, type Resolution, type Severity,
} from "@/server/services/issues";

const refresh = (fd: FormData) => {
  revalidatePath("/issues");
  revalidatePath("/operations");
  const ev = str(fd, "eventId");
  if (ev) revalidatePath(`/events/${ev}`);
  const p = str(fd, "productId");
  if (p) revalidatePath(`/inventory/${p}`);
};

/** Report from the inventory page. The stock choice is "asset:<id>" or "pool:<home>|<current>". */
export async function reportIssueAction(_p: ActionResult | null, fd: FormData) {
  let goTo: string | null = null;
  const r = await runAction(async () => {
    const stock = str(fd, "stock") ?? "";
    const [kind, rest = ""] = stock.split(":");
    const [home, current] = rest.split("|");
    const u = await requireSitePermission("issues.report", kind === "asset" ? { asset: rest } : { location: current || home });
    const res = await reportIssue(u, {
      productId: String(fd.get("productId")),
      assetId: kind === "asset" ? rest : null,
      homeLocationId: kind === "pool" ? home : null,
      fromLocationId: kind === "pool" ? current : null,
      quantity: num(fd, "quantity") ?? undefined,
      kind: (str(fd, "kind") ?? "damaged") as IssueKind,
      severity: (str(fd, "severity") ?? "medium") as Severity,
      description: str(fd, "description") ?? "",
      takeOutOfService: fd.get("takeOutOfService") === "on",
      idempotencyKey: str(fd, "idem") ?? randomUUID(),
    });
    refresh(fd);
    if (res.duplicate) return { message: "Already reported (repeat tap ignored)" };
    goTo = `/issues/${res.id}`;
    return { message: `${res.reference} reported` };
  });
  if (goTo) redirect(goTo);
  return r;
}

/** Report from the event pick list: item missing or found damaged before picking. */
export async function pickProblemAction(_p: ActionResult | null, fd: FormData) {
  return runAction(async () => {
    const u = await requireSitePermission("issues.report", { allocation: fd.get("allocationId") });
    const res = await reportPickProblem(u, {
      allocationId: String(fd.get("allocationId")),
      kind: (str(fd, "kind") ?? "missing") as IssueKind,
      quantity: num(fd, "quantity") ?? undefined,
      fromLocationId: str(fd, "fromLocationId"),
      description: str(fd, "description") ?? "",
      idempotencyKey: str(fd, "idem") ?? randomUUID(),
    });
    refresh(fd);
    if (res.duplicate) return { message: "Already reported (repeat tap ignored)" };
    return { message: `${res.reference} raised. The reservation is now ${res.quantity} short: reserve a replacement on the Kit List tab.` };
  });
}

export async function updateIssueAction(_p: ActionResult | null, fd: FormData) {
  return runAction(async () => {
    const u = await requireSitePermission("issues.manage", { issue: fd.get("issueId") });
    await updateIssue(u, {
      issueId: String(fd.get("issueId")),
      version: Number(fd.get("version")),
      status: (str(fd, "status") ?? "open") as "open",
      severity: (str(fd, "severity") ?? "medium") as Severity,
      assignedTo: str(fd, "assignedTo"),
      expectedCompletion: str(fd, "expectedCompletion"),
      note: str(fd, "note"),
    });
    revalidatePath(`/issues/${fd.get("issueId")}`);
    refresh(fd);
    return { message: "Issue updated" };
  });
}

export async function moveIssueStockAction(_p: ActionResult | null, fd: FormData) {
  return runAction(async () => {
    const u = await requireSitePermission("issues.manage", { issue: fd.get("issueId") });
    await moveIssueStock(u, { issueId: String(fd.get("issueId")), toLocationId: String(fd.get("toLocationId")), idempotencyKey: str(fd, "idem") });
    revalidatePath(`/issues/${fd.get("issueId")}`);
    refresh(fd);
    return { message: "Moved (still out of service)" };
  });
}

export async function resolveIssueAction(_p: ActionResult | null, fd: FormData) {
  return runAction(async () => {
    const outcome = str(fd, "outcome") as Resolution;
    // Writing off removes stock from the inventory: that needs stock adjustment rights.
    const u = await requireSitePermission(outcome === "written_off" ? "stock.adjust" : "issues.manage", { issue: fd.get("issueId") });
    if (!RESOLUTIONS.includes(outcome)) throw new DomainError("Choose an outcome.");
    const r = await resolveIssue(u, {
      issueId: String(fd.get("issueId")), outcome, notes: str(fd, "notes") ?? "", toLocationId: str(fd, "toLocationId"), idempotencyKey: str(fd, "idem"),
    });
    revalidatePath(`/issues/${fd.get("issueId")}`);
    refresh(fd);
    return { message: r.duplicate ? "Already recorded" : "Issue closed" };
  });
}
