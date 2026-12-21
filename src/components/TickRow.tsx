"use client";

import { useActionState, type ReactNode } from "react";
import { Icon } from "@/components/Icon";
import type { ActionResult } from "@/server/action";

/**
 * One line of a tick list: details on the left, a big round tick on the right.
 * The tick shows what the server has recorded, never a guess: it only fills in once the action has succeeded.
 * Leave out `action` for a line that can't be ticked (or unticked) by this person.
 */
export function TickRow({ done, label, action, fields, children }: {
  done: boolean;
  /** What a tick means for this line, e.g. "XLR cable 10 m picked". */
  label: string;
  action?: (prev: ActionResult | null, fd: FormData) => Promise<ActionResult>;
  fields?: Record<string, string>;
  children: ReactNode;
}) {
  const [state, formAction, pending] = useActionState(action ?? (async () => ({ ok: true }) as ActionResult), null);
  const circle = `flex h-12 w-12 items-center justify-center rounded-full border-2 ${done ? "border-ok bg-ok text-white" : "border-control bg-white text-brand"}`;
  return (
    <li className="grid grid-cols-[minmax(0,1fr)_auto] gap-x-3 px-4 py-2.5">
      <div className="min-w-0 self-center">{children}</div>
      {action ? (
        <form action={formAction} aria-busy={pending}>
          {Object.entries(fields ?? {}).map(([k, v]) => <input key={k} type="hidden" name={k} value={v} />)}
          <button type="submit" aria-pressed={done} aria-label={label} disabled={pending} className={`${circle} cursor-pointer hover:border-brand disabled:cursor-progress`}>
            {pending ? <span aria-hidden="true" className="h-5 w-5 animate-spin rounded-full border-2 border-current border-t-transparent motion-reduce:animate-none" /> : done && <Icon name="tick" />}
          </button>
        </form>
      ) : done ? <span role="img" aria-label={label} className={circle}><Icon name="tick" /></span> : null}
      <p role="status" aria-live="polite" className={!pending && state && !state.ok ? "col-span-2 mt-1 text-sm font-medium text-bad" : "sr-only"}>
        {!pending && state && (state.ok ? state.message : `✕ ${state.error}`)}
      </p>
    </li>
  );
}
