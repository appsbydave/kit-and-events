import Link from "next/link";
import { ActionForm, Field } from "@/components/ActionForm";
import { Badge, EVENT_STATUS, Empty, PageHeader, Panel } from "@/components/ui";
import { fmtDateTime, fmtDay } from "@/lib/format";
import { pageUser } from "@/server/auth/page";
import { can } from "@/server/auth/session";
import { sql } from "@/server/db";
import { limitedSites } from "@/server/permissions";
import { isDomainError } from "@/server/errors";
import { getConnection, previewImport, type PreviewRow } from "@/server/services/planning-center";
import { importPcoAction, updateFromPcoAction } from "./actions";

export const metadata = { title: "Import from Planning Center" };
const WINDOWS = [30, 60, 90, 180, 365];

export default async function PlanningCenterImport({ searchParams }: PageProps<"/events/planning-center">) {
  const user = await pageUser("events.manage");
  const sp = await searchParams;
  const days = WINDOWS.includes(Number(sp.days)) ? Number(sp.days) : 90;
  const conn = await getConnection(user);
  const header = <PageHeader title="Import from Planning Center"
    subtitle="Pick upcoming Planning Center Calendar events and Services plans to bring in as draft events, then build their kit lists as usual. Nothing is imported or changed until you choose." />;

  if (!conn.connected) {
    return (<>{header}<Panel><p className="text-sm">Planning Center isn&apos;t connected yet.{" "}
      {can(user, "settings.manage") ? <>Connect it in <Link href="/settings/planning-center" className="underline">Settings</Link>.</> : "Ask an administrator to connect it in Settings."}</p></Panel></>);
  }

  let rows: PreviewRow[] = [];
  let notes: string[] = [];
  let error: string | null = null;
  try {
    ({ rows, notes } = await previewImport(user, days));
  } catch (e) {
    if (!isDomainError(e)) throw e;
    error = e.message;
  }
  const sites = await sql<{ id: string; name: string }[]>`SELECT id, name FROM locations WHERE organisation_id = ${user.organisationId} AND type = 'site' AND NOT is_archived ORDER BY sort_order, name`;
  const fresh = rows.filter((r) => !r.local);
  const imported = rows.filter((r) => r.local);

  return (
    <>
      {header}
      <form method="get" className="flex flex-wrap items-end gap-3 mb-4 no-print">
        <label className="text-sm">Show the next
          <select name="days" defaultValue={days} className="input block">{WINDOWS.map((d) => <option key={d} value={d}>{d} days</option>)}</select></label>
        <button className="btn btn-secondary" type="submit">Refresh from Planning Center</button>
      </form>
      {notes.map((n) => <p key={n} className="mb-4 text-sm bg-warn-bg text-warn rounded p-3">{n}</p>)}
      {error && <p role="alert" className="mb-4 text-sm bg-bad-bg text-bad rounded p-3">{error}</p>}

      <div className="grid gap-5">
        <Panel title={`Not imported yet (${fresh.length})`}>
          {fresh.length ? (
            <ActionForm action={importPcoAction} submitLabel="Import ticked events" pendingLabel="Importing…" className="grid gap-4">
              <input type="hidden" name="days" value={days} />
              <fieldset>
                <legend className="sr-only">Events to import</legend>
                <ul className="divide-y divide-line">
                  {fresh.map((r) => (
                    <li key={r.id} className="py-2">
                      <label className="flex items-start gap-3 cursor-pointer">
                        <input type="checkbox" name="ids" value={r.id} className="mt-1 size-5" />
                        <span><span className="font-medium">{r.name}</span> <Badge tone="info">{r.source === "services" ? "Services" : "Calendar"}</Badge>{r.approval === "P" && <> <Badge tone="warn">Pending approval</Badge></>}
                          <span className="block text-xs text-muted">{fmtDay(r.startsAt)} {r.allDay ? "all day" : `${fmtDateTime(r.startsAt).slice(11)} to ${fmtDateTime(r.endsAt).slice(11)}`}{r.location ? ` · ${r.location}` : ""}</span></span>
                      </label>
                    </li>
                  ))}
                </ul>
              </fieldset>
              <div className="grid gap-3 sm:grid-cols-3">
                <Field label="Equipment comes from (site)" name="siteId">
                  <select id="siteId" name="siteId" className="input" defaultValue={limitedSites(user.grants, "events.manage")?.[0] ?? ""}><option value="">Decide later</option>{sites.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</select></Field>
                <Field label="Preparation starts (minutes before)" name="prepMinutes"><input id="prepMinutes" name="prepMinutes" type="number" min="0" defaultValue={60} className="input" /></Field>
                <Field label="Equipment due back (minutes after)" name="returnMinutes"><input id="returnMinutes" name="returnMinutes" type="number" min="0" defaultValue={60} className="input" /></Field>
              </div>
            </ActionForm>
          ) : <Empty>{error ? "Couldn't load events from Planning Center." : `No new Planning Center events in the next ${days} days.`}</Empty>}
        </Panel>

        <Panel title={`Already imported (${imported.length})`}>
          {imported.length ? (
            <ul className="divide-y divide-line">
              {imported.map((r) => (
                <li key={r.id} className="py-2 flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <Link href={`/events/${r.local!.id}`} className="font-medium underline">{r.local!.reference} {r.name}</Link>{" "}
                    <Badge tone={EVENT_STATUS[r.local!.status]?.tone ?? "off"}>{EVENT_STATUS[r.local!.status]?.label ?? r.local!.status}</Badge>
                    <div className="text-xs text-muted">{fmtDay(r.startsAt)}{r.location ? ` · ${r.location}` : ""}</div>
                    {r.changes.length > 0 && <p className="text-sm text-warn mt-1">▲ Changed in Planning Center: {r.changes.join(", ")}.</p>}
                  </div>
                  {r.changes.length > 0 && !["closed", "cancelled"].includes(r.local!.status) && (
                    <ActionForm action={updateFromPcoAction} submitLabel="Update from Planning Center" pendingLabel="Updating…" submitClass="btn btn-secondary" inline>
                      <input type="hidden" name="eventId" value={r.local!.id} />
                    </ActionForm>
                  )}
                </li>
              ))}
            </ul>
          ) : <Empty>None of the upcoming Planning Center events have been imported yet.</Empty>}
        </Panel>
      </div>
    </>
  );
}
