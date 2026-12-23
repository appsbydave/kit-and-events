"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { startTransition, useOptimistic, type ReactNode } from "react";
import { Icon } from "@/components/Icon";

export interface FilterChip {
  name: string;
  /** Read out to screen readers; sighted people see `any` or the chosen option. */
  label: string;
  any: string;
  options: { value: string; label: string }[];
}

/**
 * Search box with filter chips underneath, for list pages. Choosing from a chip updates the list at once.
 * Filters live in the web address, so a filtered list can be bookmarked and the back button works.
 * `children` are less common filters, folded away behind `moreLabel` with their own Apply button.
 */
export function FilterBar({ placeholder, values, chips, moreLabel, moreActive = false, children }: {
  placeholder: string;
  values: Record<string, string | undefined>;
  chips: FilterChip[];
  moreLabel?: string;
  moreActive?: boolean;
  children?: ReactNode;
}) {
  const router = useRouter();
  const path = usePathname();
  const [shown, setShown] = useOptimistic(values);
  const active = moreActive || Object.values(shown).some(Boolean);

  const go = (form: HTMLFormElement) => {
    const data = [...new FormData(form)].filter((e): e is [string, string] => typeof e[1] === "string" && e[1].trim() !== "");
    const query = new URLSearchParams(data).toString();
    startTransition(() => {
      setShown((v) => ({ ...v, ...Object.fromEntries(chips.map((c) => [c.name, data.find(([k]) => k === c.name)?.[1]])) }));
      router.push(query ? `${path}?${query}` : path, { scroll: false });
    });
  };

  return (
    <form role="search" className="no-print mb-5 grid gap-3" onSubmit={(e) => { e.preventDefault(); go(e.currentTarget); }}>
      <div className="flex max-w-2xl gap-2">
        <div className="relative min-w-0 flex-1">
          <Icon name="search" className="pointer-events-none absolute left-3.5 top-3 h-5 w-5 text-muted" />
          <input key={values.q} name="q" type="search" aria-label={placeholder} placeholder={placeholder} defaultValue={values.q} className="input !rounded-full !pl-11" />
        </div>
        <button className="btn btn-secondary !rounded-full">Search</button>
      </div>
      <div className="flex flex-wrap items-start gap-2">
        {chips.map((c) => (
          <select key={c.name} name={c.name} aria-label={`${c.label}. The list updates when you choose.`} value={shown[c.name] ?? ""} onChange={(e) => go(e.currentTarget.form!)}
            className={`chip ${shown[c.name] ? "chip-on" : ""}`}>
            <option value="">{c.any}</option>
            {c.options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
          </select>
        ))}
        {children && (
          <details className="open:w-full">
            <summary className={`chip list-none [&::-webkit-details-marker]:hidden ${moreActive ? "chip-on" : ""}`}>{moreLabel}</summary>
            <div className="mt-3 grid max-w-2xl gap-3 rounded-xl border border-line bg-panel p-4">
              {children}
              <div><button className="btn btn-secondary">Apply</button></div>
            </div>
          </details>
        )}
        {active && <Link href={path} className="inline-flex min-h-11 items-center px-2 text-sm underline">Clear</Link>}
      </div>
    </form>
  );
}
