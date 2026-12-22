"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { prepareLabelsAction } from "@/app/(app)/labels/actions";
import { canPrintLabels, LabelPrintError, printLabels } from "@/lib/label-printer";
import type { LabelTarget } from "@/server/services/labels";

type State = { step: "idle" } | { step: "busy" | "done"; text: string } | { step: "error"; text: string; unsupported?: boolean };

/** One press: makes the QR code and text, and prints them on the Bluetooth label printer. */
export function PrintLabelButton({ targets, label = "Print label", className = "btn btn-secondary" }: { targets: LabelTarget[]; label?: string; className?: string }) {
  const [state, setState] = useState<State>({ step: "idle" });
  const [printed, setPrinted] = useState(0); // a stopped batch carries on from here
  const preview = useRef<HTMLDivElement>(null);
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);

  async function print() {
    if (!canPrintLabels())
      return setState({ step: "error", unsupported: true, text: "This browser can't reach the label printer. Use Chrome on an Android phone or a computer." });
    const rest = targets.slice(printed);
    let done = printed;
    setState({ step: "busy", text: "Connecting to the printer…" });
    try {
      await printLabels(async () => {
        const r = await prepareLabelsAction(rest);
        if (!r.ok) throw new LabelPrintError(r.error);
        return r.data!;
      }, {
        connected: () => setState({ step: "busy", text: "Making the label…" }),
        label: (_i, _n, canvas) => {
          canvas.className = "w-60 max-w-full rounded border border-line";
          canvas.setAttribute("role", "img");
          canvas.setAttribute("aria-label", "The label being printed");
          preview.current?.replaceChildren(canvas);
          setState({ step: "busy", text: targets.length > 1 ? `Printing ${done + 1} of ${targets.length}…` : "Printing…" });
        },
        printed: () => { done++; },
      });
      if (!mounted.current) return;
      setPrinted(0);
      setState({ step: "done", text: targets.length > 1 ? `Printed ${targets.length} labels` : "Printed" });
    } catch (e) {
      if (!mounted.current) return;
      setPrinted(done);
      const text = e instanceof LabelPrintError ? e.message : "Something went wrong and the label didn't print. Please try again.";
      if (!(e instanceof LabelPrintError)) console.error(e);
      setState({ step: "error", text: done ? `${text} ${done} of ${targets.length} printed.` : text });
    }
  }

  return (
    <div className="no-print inline-grid gap-2 justify-items-start">
      <button type="button" className={className} onClick={print} disabled={state.step === "busy"}>
        {printed ? `Print the other ${targets.length - printed}` : label}
      </button>
      <div ref={preview} className="empty:hidden" />
      <span role="status" aria-live="polite" className="text-sm empty:hidden">
        {state.step === "busy" && state.text}
        {state.step === "done" && <span className="text-ok font-medium">✓ {state.text}</span>}
        {state.step === "error" && <span className="text-bad font-medium">✕ {state.text}</span>}
        {state.step === "error" && state.unsupported && <> <Link href="/labels" className="underline">Print on A4 instead</Link></>}
      </span>
    </div>
  );
}
