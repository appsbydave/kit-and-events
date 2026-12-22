"use client";

import { useEffect, useRef, useState, useTransition } from "react";
import type { ActionResult } from "@/server/action";
import { setQuantityAction } from "../actions";

/**
 * Change how many of one kit list line are needed. Each tap saves straight away;
 * taps made while a save is running are rolled into one more save, so the last
 * number shown is always the one stored. A refused change goes back to the saved number.
 */
export function QuantityStepper({ eventId, requirementId, name, quantity, decimals }: {
  eventId: string; requirementId: string; name: string; quantity: number; decimals: boolean;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const [result, setResult] = useState<ActionResult | null>(null);
  const [saving, start] = useTransition();
  const wanted = useRef<number | null>(null);
  const saved = useRef(quantity);
  const busy = useRef(false);
  useEffect(() => { if (!busy.current) saved.current = quantity; }, [quantity]);

  const shown = draft ?? String(quantity);
  const now = Number(shown);

  const save = (n: number) => {
    setDraft(String(n));
    wanted.current = n;
    if (busy.current) return;
    busy.current = true;
    start(async () => {
      let r: ActionResult | null = null;
      try {
        while (wanted.current !== null && wanted.current !== saved.current) {
          const q = wanted.current;
          const fd = new FormData();
          fd.set("eventId", eventId); fd.set("requirementId", requirementId); fd.set("quantity", String(q));
          r = await setQuantityAction(null, fd);
          if (!r.ok) break;
          saved.current = q;
        }
      } catch {
        r = { ok: false, error: "Couldn't save. Check your connection and try again." };
      }
      wanted.current = null;
      busy.current = false;
      start(() => { setResult(r); setDraft(null); });
    });
  };
  const typed = () => {
    if (draft === null) return;
    if (!(now > 0) || (!decimals && !Number.isInteger(now))) {
      setDraft(null);
      setResult({ ok: false, error: decimals ? "Enter a number above zero, or use Remove." : "Enter a whole number above zero, or use Remove." });
    } else save(now);
  };
  const button = "flex size-11 shrink-0 items-center justify-center rounded-lg border border-control bg-white text-xl font-semibold text-brand cursor-pointer hover:border-brand disabled:cursor-default disabled:opacity-40";

  return (
    <div>
      <div className="flex items-center gap-1" role="group" aria-label={`How many: ${name}`} aria-busy={saving}>
        <button type="button" className={button} aria-label={`One fewer ${name}`} disabled={!(now > 1)} onClick={() => save(Math.max(1, now - 1))}>−</button>
        <input className="input !w-16 text-center tabular-nums" inputMode={decimals ? "decimal" : "numeric"} aria-label={`Quantity of ${name}`} value={shown}
          onChange={(e) => setDraft(e.target.value)} onFocus={(e) => e.target.select()} onBlur={typed}
          onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); e.currentTarget.blur(); } }} />
        <button type="button" className={button} aria-label={`One more ${name}`} disabled={!Number.isFinite(now)} onClick={() => save(now + 1)}>+</button>
      </div>
      <p role="status" aria-live="polite" className={`text-xs mt-1 max-w-48 ${result && !result.ok ? "text-bad font-medium" : "text-muted"}`}>
        {saving ? "Saving…" : result && (result.ok ? `✓ ${result.message ?? "Saved"}` : `✕ ${result.error}`)}
      </p>
    </div>
  );
}
