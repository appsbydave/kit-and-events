"use client";

import { useState } from "react";
import { ActionForm } from "@/components/ActionForm";
import { setBuiltInAction } from "../actions";

export interface TickPlace {
  id: string;
  name: string;
  items: { value: string; label: string; quantity: string; builtIn: boolean }[];
}

/** Tick what is installed, place by place, then save the whole venue at once. */
export function BuiltInTicks({ siteId, places }: { siteId: string; places: TickPlace[] }) {
  const [on, setOn] = useState(() => new Set(places.flatMap((p) => p.items.filter((i) => i.builtIn).map((i) => i.value))));
  const set = (values: string[], ticked: boolean) =>
    setOn((prev) => {
      const next = new Set(prev);
      for (const v of values) if (ticked) next.add(v); else next.delete(v);
      return next;
    });
  return (
    <ActionForm keepValues action={setBuiltInAction} submitLabel="Save built-in kit" className="grid gap-4">
      <input type="hidden" name="siteId" value={siteId} />
      {[...on].map((v) => <input key={v} type="hidden" name="item" value={v} />)}
      <div className="grid items-start gap-4 lg:grid-cols-2">
        {places.map((p) => {
          const values = p.items.map((i) => i.value);
          const all = values.every((v) => on.has(v));
          return (
            <fieldset key={p.id} className="min-w-0 bg-panel border border-line rounded-xl px-4 pb-2">
              <legend className="px-1 font-semibold text-[0.95rem]">{p.name}</legend>
              {p.items.length > 1 && (
                <label className="flex items-center gap-3 min-h-11 text-sm text-muted border-b border-line">
                  <input type="checkbox" className="size-5 shrink-0" checked={all} onChange={(e) => set(values, e.target.checked)} /> Everything here
                </label>
              )}
              {p.items.map((i) => (
                <label key={i.value} className="flex items-center gap-3 min-h-11 text-sm">
                  <input type="checkbox" className="size-5 shrink-0" checked={on.has(i.value)} onChange={(e) => set([i.value], e.target.checked)} />
                  <span className="min-w-0 flex-1">{i.label}</span><span className="tabular-nums text-muted">{i.quantity}</span>
                </label>
              ))}
            </fieldset>
          );
        })}
      </div>
    </ActionForm>
  );
}
