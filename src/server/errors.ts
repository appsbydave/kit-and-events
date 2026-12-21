/** Errors that are safe to show to users. Anything else is logged and shown generically. */
export class DomainError extends Error {
  constructor(
    message: string,
    public readonly code:
      | "validation"
      | "not_found"
      | "forbidden"
      | "unauthenticated"
      | "conflict"
      | "unavailable"
      | "stale" = "validation",
    public readonly details?: unknown,
  ) {
    super(message);
    this.name = "DomainError";
  }
}

export const isDomainError = (e: unknown): e is DomainError => e instanceof DomainError;

/** Map well-known Postgres errors raised by our constraints/triggers to DomainErrors. */
export function translatePgError(e: unknown): unknown {
  const err = e as { code?: string; constraint_name?: string; message?: string };
  if (!err || typeof err !== "object" || !err.code) return e;
  if (err.code === "23P01" && err.constraint_name === "allocations_asset_no_overlap")
    return new DomainError("That asset is already reserved for an overlapping period.", "unavailable");
  if (err.code === "23505") return new DomainError("A record with that code or name already exists.", "conflict");
  if (err.code === "23514" || err.code === "23001" || err.code === "P0001")
    return new DomainError(err.message ?? "That change is not allowed.", "validation");
  return e;
}
