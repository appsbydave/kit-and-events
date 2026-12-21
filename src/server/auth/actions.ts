"use server";

import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { sql } from "@/server/db";
import { runAction, str, type ActionResult } from "@/server/action";
import { DomainError } from "@/server/errors";
import { verifyPassword } from "./password";
import { createSession, destroySession } from "./session";

// Simple in-memory throttle per email (per server instance). See docs/DECISIONS.md D-006.
const attempts = new Map<string, { n: number; until: number }>();

export async function loginAction(_prev: ActionResult | null, fd: FormData): Promise<ActionResult> {
  let mustChange = false;
  const res = await runAction(async () => {
    const email = (str(fd, "email") ?? "").toLowerCase();
    const password = String(fd.get("password") ?? "");
    const a = attempts.get(email);
    if (a && a.n >= 5 && a.until > Date.now()) throw new DomainError("Too many attempts. Please wait a few minutes.");
    const [u] = await sql<{ id: string; password_hash: string; is_active: boolean; must_change_password: boolean }[]>`
      SELECT id, password_hash, is_active, must_change_password FROM users WHERE email = ${email}`;
    const ok = u && u.is_active && (await verifyPassword(password, u.password_hash));
    if (!ok) {
      const cur = attempts.get(email) ?? { n: 0, until: 0 };
      attempts.set(email, { n: cur.n + 1, until: Date.now() + 5 * 60_000 });
      throw new DomainError("Email or password is incorrect.");
    }
    attempts.delete(email);
    await createSession(u.id, (await headers()).get("user-agent"));
    mustChange = u.must_change_password;
  });
  if (res.ok && mustChange) redirect("/account");
  if (res.ok) {
    const next = str(fd, "next");
    redirect(next && next.startsWith("/") && !next.startsWith("//") ? next : "/");
  }
  return res;
}

export async function logoutAction() {
  await destroySession();
  redirect("/login");
}
