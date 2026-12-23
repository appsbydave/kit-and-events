import { FilterBar } from "@/components/FilterBar";
import { Badge, EVENT_STATUS, Empty, LinkButton, ListRow, PageHeader, Panel } from "@/components/ui";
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
          (SELECT count(*) FROM allocations a WHERE a.event_id = e.id AND a.qty_dispatched > a.qty_returned + a.qty_consumed + a.qty_missing)
            + (SELECT count(*) FROM event_extras x WHERE x.event_id = e.id AND x.status = 'sent') AS outstanding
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
  const manage = can(user, "events.manage");
  const importLink = <LinkButton href="/events/planning-center">Import from Planning Center</LinkButton>;
  return (
    <>
      <PageHeader title="Events" subtitle={`${shown.length} event${shown.length === 1 ? "" : "s"}${showPast || from ? "" : " coming up or still open"}`}
        actions={manage ? <><span className="max-md:hidden">{importLink}</span><LinkButton href="/events/new" variant="primary">Create event</LinkButton></> : null} />
      <FilterBar placeholder="Name, reference or venue" values={{ q: q ?? undefined, status: status ?? undefined, site: site ?? undefined }}
        chips={[
          { name: "status", label: "Status", any: "Any status", options: [{ value: "overdue", label: "Overdue returns" }, ...Object.entries(EVENT_STATUS).map(([value, v]) => ({ value, label: v.label }))] },
          { name: "site", label: "Site", any: "All sites", options: sites.map((x) => ({ value: x.id, label: x.name })) },
        ]}
        moreLabel="Dates" moreActive={!!(from || to || showPast)}>
        <div className="grid gap-3 sm:grid-cols-2" key={`${from}${to}${showPast}`}>
          <div className="field"><label htmlFor="efrom">From</label><input id="efrom" name="from" type="date" defaultValue={from ?? ""} className="input" /></div>
          <div className="field"><label htmlFor="eto">To</label><input id="eto" name="to" type="date" defaultValue={to ?? ""} className="input" /></div>
          <label className="flex min-h-11 items-center gap-2.5"><input type="checkbox" name="past" value="1" defaultChecked={showPast} className="h-5 w-5" /> Include past events</label>
        </div>
      </FilterBar>
      {groups.size ? (
        <div className="grid gap-5">
          {[...groups.entries()].map(([day, list]) => (
            <section key={day}>
              <h2 className="mb-2 font-medium">{day}</h2>
              <ul className="list-card">
                {list.map((e) => (
                  <ListRow key={e.id} href={`/events/${e.id}`} icon="calendar" title={e.name}
                    detail={<>
                      <span className="block">{fmtTime(e.start_at)} to {fmtDay(e.end_at) === day ? "" : `${fmtDay(e.end_at)}, `}{fmtTime(e.end_at)}{e.venue ? `, ${e.venue}` : ""}</span>
                      <span className="hidden md:block">{e.reference}{e.event_type ? ` · ${e.event_type}` : ""}{e.site_name ? ` · from ${e.site_name}` : ""} · Prep {fmtDay(e.prep_start)} {fmtTime(e.prep_start)} · Due back {fmtDay(e.return_due)} {fmtTime(e.return_due)}</span>
                      <span className="mt-1.5 flex flex-wrap gap-1.5"><Badge tone={EVENT_STATUS[e.status].tone}>{EVENT_STATUS[e.status].label}</Badge>
                        {Number(e.outstanding) > 0 && new Date(e.return_due) < new Date() && <Badge tone="bad">Overdue return</Badge>}</span>
                    </>} />
                ))}
              </ul>
            </section>
          ))}
        </div>
      ) : <Panel><Empty>No events match.</Empty></Panel>}
      {manage && <div className="mt-5 md:hidden">{importLink}</div>}
    </>
  );
}
