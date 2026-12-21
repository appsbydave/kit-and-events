import { createHash, randomBytes } from "node:crypto";
import { cookies } from "next/headers";
import { cache } from "react";
import { sql } from "@/server/db";
import { DomainError } from "@/server/errors";
import { hasPermission, type Permission, type RoleGrant } from "@/server/permissions";

export const SESSION_COOKIE = "ke_session";

export interface CurrentUser {
  id: string;
  organisationId: string;
  email: string;
  displayName: string;
  grants: RoleGrant[];
  /** Signed in with a temporary password that must be changed before doing anything else. */
  mustChangePassword: boolean;
}

const hashToken = (t: string) => createHash("sha256").update(t).digest("hex");
const ttlHours = () => Number(process.env.SESSION_TTL_HOURS ?? 336);

export async function createSession(userId: string, userAgent?: string | null) {
  const token = randomBytes(32).toString("base64url");
  const expires = new Date(Date.now() + ttlHours() * 3600_000);
  await sql`INSERT INTO sessions (id, user_id, expires_at, user_agent) VALUES (${hashToken(token)}, ${userId}, ${expires}, ${userAgent ?? null})`;
  await sql`UPDATE users SET last_login_at = now() WHERE id = ${userId}`;
  const jar = await cookies();
  jar.set(SESSION_COOKIE, token, {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.COOKIE_SECURE === "true",
    path: "/",
    expires,
  });
}

export async function destroySession() {
  const jar = await cookies();
  const token = jar.get(SESSION_COOKIE)?.value;
  if (token) await sql`DELETE FROM sessions WHERE id = ${hashToken(token)}`;
  jar.delete(SESSION_COOKIE);
}

export async function loadUserByToken(token: string): Promise<CurrentUser | null> {
  const rows = await sql<{ id: string; organisation_id: string; email: string; display_name: string; must_change_password: boolean }[]>`
    SELECT u.id, u.organisation_id, u.email, u.display_name, u.must_change_password
    FROM sessions s JOIN users u ON u.id = s.user_id
    WHERE s.id = ${hashToken(token)} AND s.expires_at > now() AND u.is_active`;
  const u = rows[0];
  if (!u) return null;
  return {
    id: u.id,
    organisationId: u.organisation_id,
    email: u.email,
    displayName: u.display_name,
    grants: await loadGrants(u.id),
    mustChangePassword: u.must_change_password,
  };
}

export async function loadGrants(userId: string): Promise<RoleGrant[]> {
  const g = await sql<{ role: RoleGrant["role"]; site_id: string | null }[]>`
    SELECT role, site_id FROM user_roles WHERE user_id = ${userId}`;
  return g.map((r) => ({ role: r.role, siteId: r.site_id }));
}

/** Current user for this request (memoised per request). */
export const getCurrentUser = cache(async (): Promise<CurrentUser | null> => {
  const jar = await cookies();
  const token = jar.get(SESSION_COOKIE)?.value;
  return token ? loadUserByToken(token) : null;
});

export async function requireUser(): Promise<CurrentUser> {
  const u = await getCurrentUser();
  if (!u) throw new DomainError("Please sign in.", "unauthenticated");
  if (u.mustChangePassword) throw new DomainError("Please change your temporary password first (My account).", "forbidden");
  return u;
}

export function assertPermission(user: CurrentUser, perm: Permission, siteId?: string | null) {
  if (!hasPermission(user.grants, perm, siteId))
    throw new DomainError("You do not have permission to do that.", "forbidden");
}

export async function requirePermission(perm: Permission, siteId?: string | null): Promise<CurrentUser> {
  const u = await requireUser();
  assertPermission(u, perm, siteId);
  return u;
}

export const can = (user: CurrentUser, perm: Permission, siteId?: string | null) =>
  hasPermission(user.grants, perm, siteId);

/** Id (hash) of the current request's session, so a password change can keep it. */
export async function currentSessionId(): Promise<string | null> {
  const token = (await cookies()).get(SESSION_COOKIE)?.value;
  return token ? hashToken(token) : null;
}
