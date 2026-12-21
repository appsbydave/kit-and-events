import Link from "next/link";
import { notFound } from "next/navigation";
import type { ReactNode } from "react";
import { PrintButton } from "@/components/PrintButton";
import { fmtDateTime } from "@/lib/format";
import type { CurrentUser } from "@/server/auth/session";
import { sql } from "@/server/db";

export interface PrintEvent {
  id: string; name: string; reference: string; venue: string | null; start_at: Date; end_at: Date;
  organiser: string | null; site_name: string | null; org_name: string; status: string;
}

/** Loads the event for a print page. Read-only: printing never changes data. */
export async function loadPrintEvent(user: CurrentUser, id: string): Promise<PrintEvent> {
  if (!/^[0-9a-f-]{36}$/.test(id)) notFound();
  const [e] = await sql<PrintEvent[]>`
    SELECT e.id, e.name, e.reference, e.venue, e.start_at, e.end_at, e.status, u.display_name AS organiser, s.name AS site_name, o.name AS org_name
    FROM events e JOIN organisations o ON o.id = e.organisation_id
    LEFT JOIN locations s ON s.id = e.site_id LEFT JOIN users u ON u.id = e.organiser_id
    WHERE e.id = ${id} AND e.organisation_id = ${user.organisationId}`;
  if (!e) notFound();
  return e;
}

export function PrintSheet({ e, title, user, children, tab }: { e: PrintEvent; title: string; user: CurrentUser; children: ReactNode; tab: string }) {
  return (
    <article className="bg-white max-w-[200mm] mx-auto print:max-w-none">
      <div className="no-print flex flex-wrap gap-2 mb-4">
        <PrintButton label={`Print ${title.toLowerCase()}`} />
        <Link href={`/events/${e.id}?tab=${tab}`} className="btn btn-secondary">Back to event</Link>
        <span className="text-sm text-muted self-center">A4. Printing does not change any stock or progress.</span>
      </div>
      <header className="border-b-2 border-ink pb-2 mb-3">
        <div className="flex justify-between gap-4 text-xs text-muted"><span>{e.org_name}</span><span>Printed {fmtDateTime(new Date())} by {user.displayName}</span></div>
        <h1 className="text-lg font-semibold mt-1">{title}: {e.name}</h1>
        <div className="text-sm">
          {e.reference} · {fmtDateTime(e.start_at)} – {fmtDateTime(e.end_at)}
          {e.venue ? ` · ${e.venue}` : ""}{e.site_name ? ` · ${e.site_name}` : ""}{e.organiser ? ` · Organiser: ${e.organiser}` : ""}
        </div>
      </header>
      {children}
      <footer className="avoid-break mt-6 grid grid-cols-2 gap-6 text-sm">
        <div>Checked by: <span className="inline-block border-b border-ink w-48" /></div>
        <div>Date and time: <span className="inline-block border-b border-ink w-40" /></div>
      </footer>
    </article>
  );
}
