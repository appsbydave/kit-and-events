"use client";

import { useCallback, useRef, useState, useTransition } from "react";
import type { ActionResult } from "@/server/action";
import { CameraScan } from "../../scan/CameraScan";
import { scanEventAction } from "../ops-actions";

/**
 * Scan tags or equipment labels straight onto this event's list. A handheld scanner types the
 * code and presses Enter; the camera button does the same on a phone. Each scan is saved at once
 * and the box stays ready for the next one. Recent results stay on screen, newest first.
 */
export function ScanBox({ eventId, mode }: { eventId: string; mode: "pick" | "return" }) {
  const [code, setCode] = useState("");
  const [log, setLog] = useState<{ ok: boolean; text: string; n: number }[]>([]);
  const [busy, start] = useTransition();
  const input = useRef<HTMLInputElement>(null);
  const count = useRef(0);

  const send = useCallback((raw: string) => {
    const value = raw.trim();
    if (!value) return;
    setCode("");
    start(async () => {
      const fd = new FormData();
      fd.set("eventId", eventId); fd.set("mode", mode); fd.set("code", value); fd.set("idem", crypto.randomUUID());
      let r: ActionResult;
      try { r = await scanEventAction(null, fd); } catch { r = { ok: false, error: "Couldn't save. Check your connection and try again." }; }
      const n = ++count.current;
      if (navigator.vibrate) navigator.vibrate(r.ok ? 60 : [60, 80, 60]);
      start(() => setLog((l) => [{ ok: r.ok, text: r.ok ? (r.message ?? "Done") : `✕ ${r.error}`, n }, ...l].slice(0, 6)));
      input.current?.focus();
    });
  }, [eventId, mode]);

  const verb = mode === "pick" ? "pick" : "receive back";
  return (
    <div className="rounded-xl border border-line bg-panel p-3 grid gap-2">
      <form className="flex gap-2" onSubmit={(e) => { e.preventDefault(); send(code); }}>
        <label htmlFor={`scan-${mode}`} className="sr-only">Scan to {verb}</label>
        <input id={`scan-${mode}`} ref={input} value={code} onChange={(e) => setCode(e.target.value)} className="input" autoComplete="off" autoCapitalize="off" spellCheck={false}
          placeholder={mode === "pick" ? "Scan a tag or box label to pick it" : "Scan a tag or box label to receive it back"} />
        <button type="submit" className="btn btn-primary" disabled={busy || !code.trim()}>{busy ? "Saving…" : mode === "pick" ? "Pick" : "Receive"}</button>
      </form>
      <CameraScan onCode={send} label="Scan with camera" />
      <p className="text-xs text-muted">
        {mode === "pick"
          ? "A tag picks that item. A box or equipment label picks everything of that kind still to pick. Nothing is sent out until you press Send out."
          : "A tag brings that item back to its home shelf. A box or equipment label does the same for everything of that kind still out."}
      </p>
      <ul aria-live="polite" className="grid gap-1 text-sm">
        {log.map((l) => <li key={l.n} className={l.ok ? "text-ok font-medium" : "text-bad font-medium"}>{l.text}</li>)}
      </ul>
    </div>
  );
}
