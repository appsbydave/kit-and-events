"use server";

import { randomUUID } from "node:crypto";
import { revalidatePath } from "next/cache";
import { runAction, num, str, type ActionResult } from "@/server/action";
import { can, requirePermission } from "@/server/auth/session";
import { DomainError, isDomainError } from "@/server/errors";
import type { Permission } from "@/server/permissions";
import { moveExtra, type ExtraStep } from "@/server/services/extras";
import { scanForEvent } from "@/server/services/scan-ops";
import {
  closeEvent, consume, dispatch, found, markMissing, pick, putAway, receiveReturn, unpick,
} from "@/server/services/operations";

/** Each form carries a one-time key (idem) so a double-tap or retry is applied once. */
const common = (fd: FormData) => ({ allocationId: String(fd.get("allocationId")), idempotencyKey: str(fd, "idem") ?? randomUUID() });
const qty = (fd: FormData) => num(fd, "quantity") ?? undefined;
const done = (fd: FormData, message: string, duplicate?: boolean) => {
  revalidatePath(`/events/${fd.get("eventId")}`);
  revalidatePath("/operations");
  return { message: duplicate ? "Already recorded (repeat tap ignored)" : message };
};
async function op(perm: Permission, fd: FormData, fn: (u: Awaited<ReturnType<typeof requirePermission>>) => Promise<{ duplicate: boolean; quantity?: number }>, msg: (q?: number) => string) {
  return runAction(async () => {
    const u = await requirePermission(perm);
    const r = await fn(u);
    return done(fd, msg(r.quantity), r.duplicate);
  });
}

export async function pickAction(_p: ActionResult | null, fd: FormData) {
  return op("ops.pick", fd, (u) => pick(u, { ...common(fd), quantity: qty(fd), fromLocationId: str(fd, "fromLocationId"), toLocationId: str(fd, "toLocationId") }), (q) => `Picked ${q ?? ""}`);
}
export async function unpickAction(_p: ActionResult | null, fd: FormData) {
  return op("ops.pick", fd, (u) => unpick(u, { ...common(fd), quantity: qty(fd), toLocationId: str(fd, "toLocationId") }), (q) => `Put back ${q ?? ""}`);
}
export async function dispatchAction(_p: ActionResult | null, fd: FormData) {
  return op("ops.dispatch", fd, (u) => dispatch(u, { ...common(fd), quantity: qty(fd) }), (q) => `Dispatched ${q ?? ""}`);
}
export async function returnAction(_p: ActionResult | null, fd: FormData) {
  const condition = (str(fd, "condition") ?? "good") as "good" | "damaged" | "faulty" | "incomplete";
  return op("ops.return", fd, (u) => receiveReturn(u, {
    ...common(fd), quantity: qty(fd), condition, toLocationId: str(fd, "toLocationId"), putAway: fd.get("putAway") === "on", note: str(fd, "note"),
  }), (q) => condition === "good" ? (fd.get("putAway") === "on" ? `${q} back on the shelf` : `${q} received, awaiting put-away`) : `${q} received and quarantined`);
}
export async function putAwayAction(_p: ActionResult | null, fd: FormData) {
  return op("ops.putaway", fd, (u) => putAway(u, { ...common(fd), quantity: qty(fd), toLocationId: str(fd, "toLocationId") }), (q) => `Put away ${q ?? ""}`);
}
export async function consumeAction(_p: ActionResult | null, fd: FormData) {
  return op("ops.return", fd, (u) => consume(u, { ...common(fd), quantity: qty(fd) ?? 0 }), (q) => `${q} marked as used`);
}
export async function missingAction(_p: ActionResult | null, fd: FormData) {
  return op("ops.return", fd, (u) => markMissing(u, { ...common(fd), quantity: qty(fd), note: str(fd, "note") ?? "" }), (q) => `${q} marked missing`);
}
export async function foundAction(_p: ActionResult | null, fd: FormData) {
  return op("ops.return", fd, (u) => found(u, { ...common(fd), quantity: qty(fd), toLocationId: str(fd, "toLocationId") }), (q) => `${q} found, awaiting put-away`);
}

const EXTRA_PERM: Record<ExtraStep, Permission> = { pick: "ops.pick", unpick: "ops.pick", send: "ops.dispatch", back: "ops.return", used: "ops.return", missing: "ops.return" };
const EXTRA_DONE: Record<ExtraStep, string> = { pick: "Picked", unpick: "Put back", send: "Sent out", back: "Back in its place", used: "Recorded as not coming back", missing: "Marked missing" };

/** One step for a one-off item. A repeat tap finds it already done, so no one-time key is needed. */
export async function extraStepAction(_p: ActionResult | null, fd: FormData) {
  return runAction(async () => {
    const step = String(fd.get("step")) as ExtraStep;
    if (!Object.hasOwn(EXTRA_PERM, step)) throw new DomainError("Unknown step.");
    const u = await requirePermission(EXTRA_PERM[step]);
    const r = await moveExtra(u, { eventId: String(fd.get("eventId")), extraId: String(fd.get("extraId")), step, note: str(fd, "note") });
    return done(fd, EXTRA_DONE[step], r.duplicate);
  });
}

/**
 * Do one action for every listed line (e.g. "Pick everything"), each with its own idempotency key.
 * Picking also sends `from` and `qty`, one per line and in the same order, so stock kept away from home is taken from where it is.
 */
export async function bulkAction(_p: ActionResult | null, fd: FormData) {
  const kind = String(fd.get("kind"));
  const perm: Permission = kind === "pick" ? "ops.pick" : kind === "dispatch" ? "ops.dispatch" : "ops.return";
  return runAction(async () => {
    const u = await requirePermission(perm);
    const ids = fd.getAll("allocationId").map(String);
    const from = fd.getAll("from").map(String);
    const qtys = fd.getAll("qty").map(String);
    const base = str(fd, "idem") ?? randomUUID();
    let ok = 0;
    const failed: string[] = [];
    for (const [i, id] of ids.entries()) {
      try {
        const input = { allocationId: id, idempotencyKey: `${base}:${id}${from[i] ? `:${from[i]}` : ""}` };
        if (kind === "pick") await pick(u, { ...input, fromLocationId: from[i] || null, quantity: qtys[i] ? Number(qtys[i]) : undefined, toLocationId: str(fd, "toLocationId") });
        else if (kind === "dispatch") await dispatch(u, input);
        else if (kind === "return") await receiveReturn(u, { ...input, putAway: true });
        ok++;
      } catch (e) {
        failed.push(isDomainError(e) ? e.message : "unexpected error");
      }
    }
    // One-off items listed alongside the kit take the same step.
    const step: ExtraStep = kind === "pick" ? "pick" : kind === "dispatch" ? "send" : "back";
    for (const extraId of fd.getAll("extraId").map(String)) {
      try {
        await moveExtra(u, { eventId: String(fd.get("eventId")), extraId, step });
        ok++;
      } catch (e) {
        failed.push(isDomainError(e) ? e.message : "unexpected error");
      }
    }
    revalidatePath(`/events/${fd.get("eventId")}`);
    revalidatePath("/operations");
    if (failed.length) throw new DomainError(`${ok} done, ${failed.length} not done: ${failed[0]}`);
    return { message: `${ok} line${ok === 1 ? "" : "s"} done` };
  });
}

export async function closeEventAction(_p: ActionResult | null, fd: FormData) {
  return runAction(async () => {
    const u = await requirePermission("events.manage");
    await closeEvent({ ...u, canOverride: can(u, "events.close_with_exception") }, { eventId: String(fd.get("eventId")), exception: str(fd, "exception") });
    revalidatePath(`/events/${fd.get("eventId")}`);
    return { message: "Event closed" };
  });
}

/** A scan on the Pick & Dispatch or Returns tab: picks, or receives back, what the code identifies. */
export async function scanEventAction(_p: ActionResult | null, fd: FormData) {
  const mode = fd.get("mode") === "return" ? "return" : "pick";
  return runAction(async () => {
    const u = await requirePermission(mode === "pick" ? "ops.pick" : "ops.return");
    const r = await scanForEvent(u, { eventId: String(fd.get("eventId")), code: String(fd.get("code") ?? ""), mode, idempotencyKey: str(fd, "idem") ?? randomUUID() });
    revalidatePath(`/events/${fd.get("eventId")}`);
    revalidatePath("/operations");
    return { message: r.message };
  });
}
