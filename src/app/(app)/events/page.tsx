import Link from "next/link";
import { Badge, EVENT_STATUS, Empty, LinkButton, PageHeader, Panel } from "@/components/ui";
import { fmtDay, fmtTime } from "@/lib/format";
import { pageUser } from "@/server/auth/page";
import { can } from "@/server/auth/session";
import { sql } from "@/server/db";

export const metadata = { title: "Events" };
const s = (v: unknown) => (typeof v === "string" && v ? v : null);

export default async function EventsPage({ searchParams }: PageProps<"/events">) {
  const user = await pageUser("events.view");
  const sp = await searchParams;
  const status = s(sp.status);
  const site = s(sp.site);
  const from = s(sp.from);
  const to = s(sp.to);
  const q = s(sp.q);
  const showPast = sp.past === "1";
  const [events, sites] = await Promise.all([
    sql`SELECT e.id, e.reference, e.name, e.status, e.start_at, e.end_at, e.prep_start, e.return_due, e.venue, e.event_type, s.name AS site_name,
          (SELECT count(*) FROM allocations a WHERE a.event_id = e.id AND a.qty_dispatched > a.qty_returned + a.qty_consumed + a.qty_missing) AS outstanding
        FROM events e LEFT JOIN locations s ON s.id = e.site_id
        WHERE e.organisation_id = ${user.organisationId}
          AND (${status}::text IS NULL OR (${status} = 'overdue' AND e.return_due < now()) OR e.status::text = ${status})
          AND (${site}::uuid IS NULL OR e.site_id = ${site}::uuid)
          AND (${from}::date IS NULL OR e.end_at >= ${from}::date)
          AND (${to}::date IS NULL OR e.start_at < ${to}::date + 1)
          AND (${q}::text IS NULL OR lower(e.name || ' ' || e.reference || ' ' || coalesce(e.venue,'')) LIKE ${"%" + (q ?? "").toLowerCase() + "%"})
          AND (${showPast} OR ${from}::date IS NOT NULL OR ${status} = 'overdue' OR e.reserve_until >= now())
        ORDER BY e.start_at LIMIT 300`,
    sql<{ id: string; name: string }[]>`SELECT id, name FROM locations WHERE organisation_id = ${user.organisationId} AND type = 'site' ORDER BY sort_order, name`,
  ]);
  const shown = status === "overdue" ? events.filter((e) => Number(e.outstanding) > 0) : events;
  // Agenda: group by day of event start.
  const groups = new Map<string, typeof shown>();
  for (const e of shown) groups.set(fmtDay(e.start_at), [...(groups.get(fmtDay(e.start_at)) ?? []), e]);
  return (
    <>
      <PageHeader title="Events" subtitle="Agenda view. Equipment preparation and return times are shown for each event."
        actions={can(user, "events.manage") ? <><LinkButton href="/events/planning-center">Import from Planning Center</LinkButton><LinkButton href="/events/new" variant="primary">Create event</LinkButton></> : null} />
      <form className="no-print grid gap-2 sm:grid-cols-3 lg:grid-cols-4 2xl:grid-cols-6 mb-4 items-end" role="search">
        <div className="field 2xl:col-span-2"><label htmlFor="eq">Search</label><input id="eq" name="q" defaultValue={q ?? ""} className="input" placeholder="Name, reference, venue" /></div>
        <div className="field"><label htmlFor="es">Status</label>
          <select id="es" name="status" defaultValue={status ?? ""} className="input"><option value="">Any</option><option value="overdue">Overdue returns</option>
            {Object.entries(EVENT_STATUS).map(([k, v]) => <option key={k} value={k}>{v.label}</option>)}</select></div>
        <div className="field"><label htmlFor="esite">Site</label>
          <select id="esite" name="site" defaultValue={site ?? ""} className="input"><option value="">All sites</option>{sites.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</select></div>
        <div className="field"><label htmlFor="efrom">From</label><input id="efrom" name="from" type="date" defaultValue={from ?? ""} className="input" /></div>
        <div className="flex gap-2 items-end">
          <div className="field flex-1"><label htmlFor="eto">To</label><input id="eto" name="to" type="date" defaultValue={to ?? ""} className="input" /></div>
          <button className="btn btn-secondary">Apply</button>
        </div>
        <label className="text-sm inline-flex gap-1 items-center"><input type="checkbox" name="past" value="1" defaultChecked={showPast} /> Include past events</label>
      </form>
      <Panel>
        {groups.size ? [...groups.entries()].map(([day, list]) => (
          <div key={day} className="mb-4 last:mb-0">
            <h2 className="text-sm font-semibold text-muted border-b border-line pb-1 mb-1">{day}</h2>
            <ul className="divide-y divide-line">
              {list.map((e) => (
                <li key={e.id} className="py-2 grid sm:grid-cols-[6rem_1fr_auto] gap-x-4 gap-y-1 items-start">
                  <div className="tabular-nums text-sm">{fmtTime(e.start_at)}–{fmtTime(e.end_at)}</div>
                  <div>
                    <Link href={`/events/${e.id}`} className="font-medium hover:underline">{e.name}</Link>
                    <div className="text-xs text-muted">{e.reference}{e.event_type ? ` · ${e.event_type}` : ""}{e.venue ? ` · ${e.venue}` : ""}{e.site_name ? ` · from ${e.site_name}` : ""}</div>
                    <div className="text-xs text-muted">Prep {fmtDay(e.prep_start)} {fmtTime(e.prep_start)} · Due back {fmtDay(e.return_due)} {fmtTime(e.return_due)}</div>
                  </div>
                  <div className="space-x-1"><Badge tone={EVENT_STATUS[e.status].tone}>{EVENT_STATUS[e.status].label}</Badge>
                    {Number(e.outstanding) > 0 && new Date(e.return_due) < new Date() && <Badge tone="bad">Overdue return</Badge>}</div>
                </li>
              ))}
            </ul>
          </div>
        )) : <Empty>No events match.</Empty>}
      </Panel>
    </>
  );
}
