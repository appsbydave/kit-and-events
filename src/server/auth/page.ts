import "server-only";
import { redirect } from "next/navigation";
import type { Permission } from "@/server/permissions";
import { can, getCurrentUser, type CurrentUser } from "./session";

/** For server components: signed-in user or redirect to /login; optional permission gate. */
export async function pageUser(perm?: Permission): Promise<CurrentUser> {
  const u = await getCurrentUser();
  if (!u) redirect("/login");
  if (perm && !can(u, perm)) redirect("/no-access");
  return u;
}
