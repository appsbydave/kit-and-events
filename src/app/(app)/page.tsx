import Link from "next/link";
import { Icon, type IconName } from "@/components/Icon";
import { Badge, EVENT_STATUS, Empty } from "@/components/ui";
import { fmtWhen } from "@/lib/format";
import { pageUser } from "@/server/auth/page";
import { can } from "@/server/auth/session";
import { sql } from "@/server/db";
import { homeJobs, type Job, type JobKind } from "@/server/services/home";

export const metadata = { title: "Home" };

const JOB_ICON: Record<JobKind, IconName> = {
  return: "van", pick: "pick", send: "van", kit_list: "calendar", put_away: "box", close: "count", problems: "warning",
};
const SHOWN = 6;

export default async function HomePage() {
  const user = await pageUser();
  const org = user.organisationId;
  // Every figure below is calculated live from the database.
  const [jobs, upcoming, [low]] = await Promise.all([
    homeJobs(org, (perm, site) => can(user, perm, site)),
    sql<{ id: string; name: string; status: string; start_at: Date; venue: string | null }[]>`
      SELECT id, name, status::text AS status, start_at, venue FROM events
      WHERE organisation_id = ${org} AND status NOT IN ('closed', 'cancelled') AND end_at >= now()
      ORDER BY start_at LIMIT 6`,
    sql<{ n: number }[]>`
      SELECT count(*)::int AS n FROM products p WHERE p.organisation_id = ${org} AND p.min_stock IS NOT NULL AND NOT p.is_archived
        AND coalesce((SELECT sum(quantity) FROM stock_balances b WHERE b.product_id = p.id AND b.state = 'stored'), 0) < p.min_stock`,
  ]);
  const [next, ...rest] = jobs;
  const quick: { href: string; label: string; icon: IconName }[] = [
    ...(can(user, "events.manage") ? [{ href: "/events/new", label: "New event", icon: "plus" as const }] : []),
    { href: "/inventory", label: "Find kit", icon: "search" },
    { href: "/scan", label: "Scan", icon: "scan" },
    ...(can(user, "issues.report") ? [{ href: "/issues", label: "Report a problem", icon: "warning" as const }] : []),
  ];
  return (
    <>
      <h1 className="mb-4 text-2xl font-medium">Home</h1>
      <div className="grid items-start gap-6 lg:grid-cols-2">
        <div className="grid min-w-0 gap-6">
          {next ? <NextJob job={next} /> : (
            <section className="rounded-xl border border-line bg-panel p-5">
              <h2 className="flex items-center gap-2 text-lg font-medium"><Icon name="tick" className="h-6 w-6 text-ok" />Nothing needs doing right now</h2>
              <p className="mt-1 text-muted">Jobs appear here when an event needs kit, or kit needs putting away.</p>
            </section>
          )}
          <nav aria-label="Shortcuts">
            <ul className="grid grid-cols-4 gap-2">
              {quick.map((q) => (
                <li key={q.href}>
                  <Link href={q.href} className="group flex flex-col items-center gap-1.5 text-center text-sm leading-tight">
                    <span className="flex h-14 w-14 items-center justify-center rounded-2xl border border-line bg-panel text-brand-dark group-hover:border-brand"><Icon name={q.icon} /></span>
                    {q.label}
                  </Link>
                </li>
              ))}
            </ul>
          </nav>
          {(rest.length > 0 || low.n > 0) && (
            <section>
              <h2 className="mb-2 font-medium">Also needs doing</h2>
              <ul className="divide-y divide-line overflow-hidden rounded-xl border border-line bg-panel">
                {rest.slice(0, SHOWN).map((j) => (
                  <JobRow key={j.href + j.kind} href={j.href} icon={JOB_ICON[j.kind]} title={j.title} overdue={j.overdue}
                    detail={j.at ? `${j.detail} · ${j.atLabel} ${fmtWhen(j.at)}` : j.detail} />
                ))}
                {low.n > 0 && <JobRow href="/inventory?status=low" icon="box" title={`Restock ${low.n} ${low.n === 1 ? "item" : "items"}`} detail="Below the minimum you set" />}
              </ul>
              {rest.length > SHOWN && <p className="mt-2 text-sm"><Link href="/operations" className="underline">See everything in Pick &amp; return</Link></p>}
            </section>
          )}
        </div>
        <section className="min-w-0">
          <div className="mb-2 flex items-baseline justify-between gap-2">
            <h2 className="font-medium">Coming up</h2>
            <Link href="/events" className="text-sm underline">All events</Link>
          </div>
          <div className="rounded-xl border border-line bg-panel">
            {upcoming.length ? (
              <ul className="divide-y divide-line">
                {upcoming.map((e) => (
                  <li key={e.id}>
                    <Link href={`/events/${e.id}`} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-4 py-3 hover:bg-canvas">
                      <span className="min-w-0 flex-1 basis-48">
                        <span className="block font-medium">{e.name}</span>
                        <span className="block text-sm text-muted">{fmtWhen(e.start_at)}{e.venue ? `, ${e.venue}` : ""}</span>
                      </span>
                      <Badge tone={EVENT_STATUS[e.status].tone}>{EVENT_STATUS[e.status].label}</Badge>
                    </Link>
                  </li>
                ))}
              </ul>
            ) : <Empty>No events coming up.</Empty>}
          </div>
        </section>
      </div>
    </>
  );
}

function NextJob({ job }: { job: Job }) {
  return (
    <section aria-labelledby="next-job" className="grid gap-3 rounded-xl border border-line bg-panel p-4 md:p-5">
      <div className="flex flex-wrap items-center justify-between gap-2 text-sm text-muted">
        <span>Next job</span>
        {job.overdue ? <Badge tone="bad">Overdue: was due {fmtWhen(job.at!)}</Badge> : job.at && <span>{job.atLabel} {fmtWhen(job.at)}</span>}
      </div>
      <div>
        <h2 id="next-job" className="text-xl font-semibold leading-tight md:text-2xl">{job.title}</h2>
        <p className="mt-1 text-muted">{job.detail}</p>
      </div>
      {job.progress && (
        <div aria-hidden="true" className="h-2 overflow-hidden rounded-full bg-brand-pale">
          <div className="h-full rounded-full bg-marker" style={{ width: `${Math.round((job.progress.done / Math.max(job.progress.total, 1)) * 100)}%` }} />
        </div>
      )}
      <Link href={job.href} className="btn btn-primary !min-h-12 !text-base">{job.action}</Link>
    </section>
  );
}

function JobRow({ href, icon, title, detail, overdue = false }: { href: string; icon: IconName; title: string; detail: string; overdue?: boolean }) {
  return (
    <li>
      <Link href={href} className="flex min-h-16 items-center gap-3.5 px-4 py-3 hover:bg-canvas">
        <Icon name={icon} className="h-6 w-6 text-brand-dark" />
        <span className="min-w-0 flex-1">
          <span className="block font-medium">{title} {overdue && <Badge tone="bad">Overdue</Badge>}</span>
          <span className="block text-sm text-muted">{detail}</span>
        </span>
        <Icon name="chevron" className="h-5 w-5 text-muted" />
      </Link>
    </li>
  );
}
