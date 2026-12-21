import { randomBytes } from "node:crypto";
import { z } from "zod";
import { sql as rootSql } from "@/server/db";
import { DomainError } from "@/server/errors";
import { hashPassword, validatePassword, verifyPassword } from "@/server/auth/password";
import type { Role } from "@/server/permissions";
import { inTransaction, type Actor, type Tx } from "./inventory";
import { audit } from "./reservations";

/*
 * User administration. Users are never deleted (history refers to them);
 * they are deactivated instead, which also ends their sessions.
 * There must always be at least one active administrator.
 */

export const ROLES = ["admin", "event_manager", "storekeeper", "volunteer", "read_only"] as const;

const grantSchema = z.object({ role: z.enum(ROLES), siteId: z.string().uuid().nullable() });
export const userSchema = z.object({
  email: z.string().trim().toLowerCase().email("Enter a valid email address"),
  displayName: z.string().trim().min(1, "Enter a name").max(120),
  grants: z.array(grantSchema).min(1, "Give the user at least one role"),
});

/** Readable temporary password: 12 characters from an unambiguous alphabet. */
export function temporaryPassword() {
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789";
  const bytes = randomBytes(12);
  return Array.from(bytes, (b) => alphabet[b % alphabet.length]).join("");
}

async function assertSitesBelong(tx: Tx, actor: Actor, grants: { siteId: string | null }[]) {
  for (const g of grants) {
    if (!g.siteId) continue;
    const [s] = await tx`SELECT 1 FROM locations WHERE id = ${g.siteId} AND organisation_id = ${actor.organisationId} AND type = 'site'`;
    if (!s) throw new DomainError("Choose a valid site for a site-limited role.");
  }
}

async function activeAdminCount(tx: Tx, orgId: string, excludingUserId?: string) {
  const [{ n }] = await tx`
    SELECT count(DISTINCT u.id)::int AS n FROM users u JOIN user_roles r ON r.user_id = u.id
    WHERE u.organisation_id = ${orgId} AND u.is_active AND r.role = 'admin' AND r.site_id IS NULL
      AND (${excludingUserId ?? null}::uuid IS NULL OR u.id <> ${excludingUserId ?? null}::uuid)`;
  return n as number;
}

async function writeGrants(tx: Tx, userId: string, grants: { role: Role; siteId: string | null }[]) {
  await tx`DELETE FROM user_roles WHERE user_id = ${userId}`;
  const seen = new Set<string>();
  for (const g of grants) {
    const k = `${g.role}|${g.siteId ?? ""}`;
    if (seen.has(k)) continue;
    seen.add(k);
    await tx`INSERT INTO user_roles (user_id, role, site_id) VALUES (${userId}, ${g.role}, ${g.siteId})`;
  }
}

const describe = (grants: { role: Role; siteId: string | null }[]) => grants.map((g) => g.role + (g.siteId ? "@site" : "")).join(", ");

/** Create a user with a temporary password, returned once so it can be passed on. */
export async function createUser(actor: Actor, raw: unknown, sql = rootSql) {
  const v = userSchema.parse(raw);
  const password = temporaryPassword();
  const hash = await hashPassword(password);
  const id = await inTransaction(async (tx) => {
    const [dupe] = await tx`SELECT organisation_id FROM users WHERE email = ${v.email}`;
    if (dupe) throw new DomainError("A user with that email already exists.", "conflict");
    await assertSitesBelong(tx, actor, v.grants);
    const [u] = await tx<{ id: string }[]>`
      INSERT INTO users (organisation_id, email, display_name, password_hash, must_change_password)
      VALUES (${actor.organisationId}, ${v.email}, ${v.displayName}, ${hash}, true) RETURNING id`;
    await writeGrants(tx, u.id, v.grants);
    await audit(tx, actor, "user", u.id, "create", `Added user ${v.displayName} (${describe(v.grants)})`);
    return u.id;
  }, sql);
  return { id, password };
}

export async function updateUser(actor: Actor, userId: string, raw: unknown, sql = rootSql) {
  const v = userSchema.parse(raw);
  return inTransaction(async (tx) => {
    const [u] = await tx`SELECT * FROM users WHERE id = ${userId} AND organisation_id = ${actor.organisationId} FOR UPDATE`;
    if (!u) throw new DomainError("User not found.", "not_found");
    const [dupe] = await tx`SELECT 1 FROM users WHERE email = ${v.email} AND id <> ${userId}`;
    if (dupe) throw new DomainError("Another user already has that email.", "conflict");
    await assertSitesBelong(tx, actor, v.grants);
    const staysAdmin = v.grants.some((g) => g.role === "admin" && !g.siteId);
    if (u.is_active && !staysAdmin && (await activeAdminCount(tx, actor.organisationId, userId)) === 0)
      throw new DomainError("This is the only administrator. Make someone else an administrator first.", "conflict");
    await tx`UPDATE users SET email = ${v.email}, display_name = ${v.displayName}, updated_at = now() WHERE id = ${userId}`;
    await writeGrants(tx, userId, v.grants);
    await audit(tx, actor, "user", userId, "update", `Updated ${v.displayName}: ${describe(v.grants)}`,
      u.email !== v.email ? { email: { from: u.email, to: v.email } } : undefined);
  }, sql);
}

export async function setUserActive(actor: Actor, userId: string, active: boolean, sql = rootSql) {
  return inTransaction(async (tx) => {
    const [u] = await tx`SELECT * FROM users WHERE id = ${userId} AND organisation_id = ${actor.organisationId} FOR UPDATE`;
    if (!u) throw new DomainError("User not found.", "not_found");
    if (!active) {
      if (userId === actor.id) throw new DomainError("You can't deactivate your own account.", "conflict");
      if ((await activeAdminCount(tx, actor.organisationId, userId)) === 0)
        throw new DomainError("This is the only administrator. Make someone else an administrator first.", "conflict");
      await tx`DELETE FROM sessions WHERE user_id = ${userId}`;
    }
    await tx`UPDATE users SET is_active = ${active}, updated_at = now() WHERE id = ${userId}`;
    await audit(tx, actor, "user", userId, active ? "reactivate" : "deactivate", `${active ? "Reactivated" : "Deactivated"} ${u.display_name}`);
  }, sql);
}

/** Admin reset: new temporary password, all sessions ended. */
export async function resetPassword(actor: Actor, userId: string, sql = rootSql) {
  const password = temporaryPassword();
  const hash = await hashPassword(password);
  await inTransaction(async (tx) => {
    const [u] = await tx`SELECT display_name FROM users WHERE id = ${userId} AND organisation_id = ${actor.organisationId} FOR UPDATE`;
    if (!u) throw new DomainError("User not found.", "not_found");
    await tx`UPDATE users SET password_hash = ${hash}, must_change_password = true, updated_at = now() WHERE id = ${userId}`;
    await tx`DELETE FROM sessions WHERE user_id = ${userId}`;
    await audit(tx, actor, "user", userId, "password.reset", `Reset password for ${u.display_name}`);
  }, sql);
  return password;
}

/** Signed-in user changes their own password. Other sessions are ended. */
export async function changeOwnPassword(
  actor: Actor,
  input: { current: string; next: string; confirm: string; keepSessionId?: string },
  sql = rootSql,
) {
  if (input.next !== input.confirm) throw new DomainError("The new passwords don't match.");
  const problem = validatePassword(input.next);
  if (problem) throw new DomainError(problem);
  if (input.next === input.current) throw new DomainError("Choose a password different from the current one.");
  const [u] = await sql`SELECT password_hash FROM users WHERE id = ${actor.id}`;
  if (!u || !(await verifyPassword(input.current, u.password_hash))) throw new DomainError("Your current password is incorrect.");
  const hash = await hashPassword(input.next);
  await inTransaction(async (tx) => {
    await tx`UPDATE users SET password_hash = ${hash}, must_change_password = false, updated_at = now() WHERE id = ${actor.id}`;
    await tx`DELETE FROM sessions WHERE user_id = ${actor.id} AND id <> ${input.keepSessionId ?? ""}`;
    await audit(tx, actor, "user", actor.id, "password.change", "Changed own password");
  }, sql);
}
