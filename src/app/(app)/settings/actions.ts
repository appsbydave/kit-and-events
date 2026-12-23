"use server";

import { revalidatePath } from "next/cache";
import { runAction, str, type ActionResult } from "@/server/action";
import { getCurrentUser, currentSessionId, requirePermission } from "@/server/auth/session";
import { DomainError } from "@/server/errors";
import { logoToDataUrl, updateOrganisation } from "@/server/services/organisation";
import { connect as connectPco, disconnect as disconnectPco } from "@/server/services/planning-center";
import { ROLES, changeOwnPassword, createUser, resetPassword, setUserActive, updateUser } from "@/server/services/users";

/** Form sends role_<n> and site_<n> pairs; empty role rows are ignored. */
function grantsFromForm(fd: FormData) {
  const grants: { role: (typeof ROLES)[number]; siteId: string | null }[] = [];
  for (let i = 0; i < 5; i++) {
    const role = str(fd, `role_${i}`);
    if (!role) continue;
    if (!(ROLES as readonly string[]).includes(role)) throw new DomainError("Choose a valid role.");
    grants.push({ role: role as (typeof ROLES)[number], siteId: str(fd, `site_${i}`) });
  }
  return grants;
}
const userFromForm = (fd: FormData) => ({ email: str(fd, "email") ?? "", displayName: str(fd, "displayName") ?? "", grants: grantsFromForm(fd) });

export async function createUserAction(_p: ActionResult | null, fd: FormData) {
  return runAction(async () => {
    const u = await requirePermission("users.manage");
    const { password } = await createUser(u, userFromForm(fd));
    revalidatePath("/settings", "layout");
    return { message: `Person added. Temporary password: ${password} (shown once; they'll be asked to change it when they sign in)` };
  });
}

export async function updateUserAction(_p: ActionResult | null, fd: FormData) {
  return runAction(async () => {
    const u = await requirePermission("users.manage");
    const id = String(fd.get("userId"));
    await updateUser(u, id, userFromForm(fd));
    revalidatePath(`/settings/users/${id}`);
    revalidatePath("/settings", "layout");
    return { message: "Saved" };
  });
}

export async function setActiveAction(_p: ActionResult | null, fd: FormData) {
  return runAction(async () => {
    const u = await requirePermission("users.manage");
    const id = String(fd.get("userId"));
    const active = fd.get("active") === "1";
    await setUserActive(u, id, active);
    revalidatePath(`/settings/users/${id}`);
    revalidatePath("/settings", "layout");
    return { message: active ? "Reactivated" : "Deactivated and signed out" };
  });
}

export async function resetPasswordAction(_p: ActionResult | null, fd: FormData) {
  return runAction(async () => {
    const u = await requirePermission("users.manage");
    const pw = await resetPassword(u, String(fd.get("userId")));
    return { message: `New temporary password: ${pw} (shown once)` };
  });
}

/** Works even while a temporary password is in force, so it uses getCurrentUser directly. */
export async function changePasswordAction(_p: ActionResult | null, fd: FormData) {
  return runAction(async () => {
    const u = await getCurrentUser();
    if (!u) throw new DomainError("Please sign in.", "unauthenticated");
    await changeOwnPassword(u, {
      current: String(fd.get("current") ?? ""), next: String(fd.get("next") ?? ""), confirm: String(fd.get("confirm") ?? ""),
      keepSessionId: (await currentSessionId()) ?? undefined,
    });
    revalidatePath("/", "layout");
    return { message: "Password changed. Other devices have been signed out." };
  });
}

export async function updateOrganisationAction(_p: ActionResult | null, fd: FormData) {
  return runAction(async () => {
    const u = await requirePermission("settings.manage");
    const file = fd.get("logo");
    const logo = fd.get("removeLogo") === "1" ? ({ remove: true } as const)
      : file instanceof File && file.size > 0 ? { set: await logoToDataUrl(file) } : null;
    await updateOrganisation(u, { name: str(fd, "name") ?? "", appName: str(fd, "appName") ?? "" }, logo);
    revalidatePath("/", "layout");
    return { message: "Saved" };
  });
}

export async function updateEventDefaultsAction(_p: ActionResult | null, fd: FormData) {
  return runAction(async () => {
    const u = await requirePermission("settings.manage");
    await updateOrganisation(u, { defaultTurnaroundMinutes: str(fd, "defaultTurnaroundMinutes") ?? NaN }, null);
    revalidatePath("/settings", "layout");
    return { message: "Saved" };
  });
}

export async function connectPlanningCenterAction(_p: ActionResult | null, fd: FormData) {
  return runAction(async () => {
    const u = await requirePermission("settings.manage");
    await connectPco(u, { appId: str(fd, "pcoAppId") ?? "", secret: str(fd, "pcoSecret") ?? "" });
    revalidatePath("/settings", "layout");
    return { message: "Planning Center connected" };
  });
}

export async function disconnectPlanningCenterAction() {
  return runAction(async () => {
    const u = await requirePermission("settings.manage");
    await disconnectPco(u);
    revalidatePath("/settings", "layout");
    return { message: "Planning Center disconnected. Imported events are kept." };
  });
}
