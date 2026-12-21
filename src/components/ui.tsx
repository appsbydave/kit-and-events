import Link from "next/link";
import type { ReactNode } from "react";

export function PageHeader({ title, subtitle, actions }: { title: string; subtitle?: ReactNode; actions?: ReactNode }) {
  return (
    <div className="flex flex-wrap items-start justify-between gap-3 mb-5">
      <div>
        <h1 className="text-2xl font-medium">{title}</h1>
        {subtitle && <div className="text-sm text-muted mt-0.5">{subtitle}</div>}
      </div>
      {actions && <div className="flex flex-wrap gap-2 no-print">{actions}</div>}
    </div>
  );
}

export function Panel({ id, title, children, actions, className = "" }: { id?: string; title?: string; children: ReactNode; actions?: ReactNode; className?: string }) {
  return (
    <section id={id} className={`scroll-mt-20 min-w-0 bg-panel border border-line rounded-xl ${className}`}>
      {title && (
        <div className="flex items-center justify-between gap-2 px-4 py-2.5 border-b border-line">
          <h2 className="font-semibold text-[0.95rem]">{title}</h2>
          {actions}
        </div>
      )}
      <div className="p-4">{children}</div>
    </section>
  );
}

export type Tone = "ok" | "warn" | "bad" | "info" | "off";
const toneCls: Record<Tone, string> = {
  ok: "bg-ok-bg text-ok",
  warn: "bg-warn-bg text-warn",
  bad: "bg-bad-bg text-bad",
  info: "bg-info-bg text-info",
  off: "bg-off-bg text-off",
};
const toneIcon: Record<Tone, string> = { ok: "●", warn: "▲", bad: "■", info: "◆", off: "○" };

/** Status label: colour + shape + text, never colour alone. */
export function Badge({ tone, children }: { tone: Tone; children: ReactNode }) {
  return (
    <span className={`inline-flex items-center gap-1 whitespace-nowrap rounded-md px-2 py-0.5 text-xs font-semibold ${toneCls[tone]}`}>
      <span aria-hidden="true" className="text-[0.6rem]">{toneIcon[tone]}</span>
      {children}
    </span>
  );
}

export function Empty({ children }: { children: ReactNode }) {
  return <p className="text-sm text-muted py-6 text-center">{children}</p>;
}

export function LinkButton({ href, children, variant = "secondary" }: { href: string; children: ReactNode; variant?: "primary" | "secondary" }) {
  return (
    <Link href={href} className={`btn btn-${variant}`}>
      {children}
    </Link>
  );
}

export const STATE_LABEL: Record<string, { label: string; tone: Tone }> = {
  stored: { label: "In store", tone: "ok" },
  picked: { label: "Picked", tone: "info" },
  dispatched: { label: "Dispatched", tone: "info" },
  in_transit: { label: "In transit", tone: "info" },
  awaiting_inspection: { label: "Awaiting inspection", tone: "warn" },
  awaiting_putaway: { label: "Awaiting put-away", tone: "warn" },
  quarantined: { label: "Quarantined", tone: "bad" },
  missing: { label: "Missing", tone: "bad" },
};

export const EVENT_STATUS: Record<string, { label: string; tone: Tone }> = {
  draft: { label: "Draft", tone: "off" },
  requirements_ready: { label: "Requirements ready", tone: "warn" },
  confirmed: { label: "Confirmed & reserved", tone: "info" },
  preparing: { label: "Preparing", tone: "info" },
  ready_for_dispatch: { label: "Ready for dispatch", tone: "info" },
  dispatched: { label: "Dispatched / on site", tone: "info" },
  returning: { label: "Returning", tone: "warn" },
  reconciliation: { label: "Reconciliation", tone: "warn" },
  closed: { label: "Closed", tone: "ok" },
  cancelled: { label: "Cancelled", tone: "off" },
};
