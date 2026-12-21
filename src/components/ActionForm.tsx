"use client";

import { useActionState, useEffect, useRef, type ReactNode } from "react";
import type { ActionResult } from "@/server/action";

/**
 * Form bound to a server action. Shows pending, success and failure states
 * explicitly; a failed request is never shown as success.
 */
export function ActionForm({
  action,
  children,
  submitLabel,
  pendingLabel = "Saving…",
  className = "",
  resetOnSuccess = false,
  submitClass = "btn btn-primary",
  inline = false,
}: {
  action: (prev: ActionResult | null, fd: FormData) => Promise<ActionResult>;
  children?: ReactNode;
  submitLabel: string;
  pendingLabel?: string;
  className?: string;
  resetOnSuccess?: boolean;
  submitClass?: string;
  inline?: boolean;
}) {
  const [state, formAction, pending] = useActionState(action, null);
  const ref = useRef<HTMLFormElement>(null);
  useEffect(() => {
    if (state?.ok && resetOnSuccess) ref.current?.reset();
  }, [state, resetOnSuccess]);
  return (
    <form ref={ref} action={formAction} className={inline ? `flex flex-wrap items-center gap-2 ${className}` : className} aria-busy={pending}>
      {children}
      <div className={inline ? "inline-flex flex-wrap items-center gap-2" : "flex flex-wrap items-center gap-3 mt-3"}>
        <button type="submit" className={submitClass} disabled={pending}>
          {pending ? pendingLabel : submitLabel}
        </button>
        <span role="status" aria-live="polite" className="text-sm">
          {!pending && state?.ok && <span className="text-ok font-medium">✓ {state.message ?? "Saved"}</span>}
          {!pending && state && !state.ok && <span className="text-bad font-medium">✕ {state.error}</span>}
        </span>
      </div>
    </form>
  );
}

/** `id` is the control's id when it differs from `name` (e.g. several forms on one page). */
export function Field({ label, name, id, hint, children }: { label: string; name: string; id?: string; hint?: string; children?: ReactNode }) {
  return (
    <div className="field">
      <label htmlFor={id ?? name}>{label}</label>
      {children ?? <input id={name} name={name} className="input" />}
      {hint && <span className="hint">{hint}</span>}
    </div>
  );
}
