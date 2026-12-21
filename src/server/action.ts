import "server-only";
import { ZodError } from "zod";
import { isDomainError, translatePgError } from "@/server/errors";

export type ActionResult<T = unknown> = { ok: true; message?: string; data?: T } | { ok: false; error: string; fieldErrors?: Record<string, string> };

/**
 * Wrap a server action body so that users always get an explicit success or
 * failure, never a silent one. Unexpected errors are logged, not leaked.
 */
export async function runAction<T>(fn: () => Promise<{ message?: string; data?: T } | void>): Promise<ActionResult<T>> {
  try {
    const r = (await fn()) ?? {};
    return { ok: true, ...r };
  } catch (raw) {
    // Let Next.js redirects/notFound propagate.
    if (raw && typeof raw === "object" && "digest" in raw && String((raw as { digest: unknown }).digest).startsWith("NEXT_")) throw raw;
    if (raw instanceof ZodError) {
      const fieldErrors: Record<string, string> = {};
      for (const i of raw.issues) fieldErrors[i.path.join(".")] ??= i.message;
      return { ok: false, error: raw.issues[0]?.message ?? "Please check the form.", fieldErrors };
    }
    const e = translatePgError(raw);
    if (isDomainError(e)) return { ok: false, error: e.message };
    console.error(raw);
    return { ok: false, error: "Something went wrong and nothing was saved. Please try again." };
  }
}

export const str = (fd: FormData, k: string) => {
  const v = fd.get(k);
  return typeof v === "string" && v.trim() !== "" ? v.trim() : null;
};
export const num = (fd: FormData, k: string) => {
  const v = str(fd, k);
  return v === null ? null : Number(v);
};
