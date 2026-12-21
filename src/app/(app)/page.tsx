import Link from "next/link";
import { Badge, EVENT_STATUS, LinkButton, PageHeader, Panel, Empty } from "@/components/ui";
import { fmtDay, fmtTime } from "@/lib/format";
import { pageUser } from "@/server/auth/page";
import { can } from "@/server/auth/session";
import { sql } from "@/server/db";

export const metadata = { title: "Dashboard" };

export default async function Dashboard() {
  const user = await pageUser();
  const org = user.organisationId;
  // Every figure below is calculated live from the database.
  const [[stats], upcoming, shortages] = await Promise.all([
    sql<{ out: number; awaiting_putaway: number; awaiting_inspection: number; quarantined: number; missing: number; misplaced: number; low: number; overdue: number }[]>`
      WITH units AS (
        SELECT product_id, state, 1::numeric AS qty, home_location_id, current_location_id FROM assets WHERE organisation_id = ${org} AND retired_at IS NULL
        UNION ALL SELECT product_id, state, quantity, home_location_id, current_location_id FROM stock_balances WHERE organisation_id = ${org}
      )
      SELECT
        coalesce(sum(qty) FILTER (WHERE state IN ('picked','dispatched','in_transit')),0) AS out,
        coalesce(sum(qty) FILTER (WHERE state = 'awaiting_putaway'),0) AS awaiting_putaway,
        coalesce(sum(qty) FILTER (WHERE state = 'awaiting_inspection'),0) AS awaiting_inspection,
        coalesce(sum(qty) FILTER (WHERE state = 'quarantined'),0) AS quarantined,
        coalesce(sum(qty) FILTER (WHERE state = 'missing'),0) AS missing,
        coalesce(sum(qty) FILTER (WHERE state = 'stored' AND current_location_id <> home_location_id),0) AS misplaced,
        (SELECT count(*) FROM products p WHERE p.organisation_id = ${org} AND p.min_stock IS NOT NULL AND NOT p.is_archived
           AND coalesce((SELECT sum(quantity) FROM stock_balances b WHERE b.product_id = p.id AND b.state = 'stored'),0) < p.min_stock) AS low,
        (SELECT count(*) FROM events e WHERE e.organisation_id = ${org} AND e.return_due < now()
           AND EXISTS (SELECT 1 FROM allocations a WHERE a.event_id = e.id AND a.qty_dispatched > a.qty_returned + a.qty_consumed + a.qty_missing)) AS overdue
      FROM units`,
    sql`SELECT id, reference, name, status, start_at, prep_start, venue FROM events
        WHERE organisation_id = ${org} AND status NOT IN ('closed','cancelled') AND reserve_until >= now() AND prep_start < now() + interval '14 days'
        ORDER BY prep_start LIMIT 12`,
    sql`SELECT e.id, e.reference, e.name, e.start_at, sum(greatest(r.req - coalesce(a.alloc,0),0)) AS short
        FROM events e
        JOIN (SELECT event_id, product_id, sum(quantity) AS req FROM event_requirements WHERE NOT is_optional GROUP BY 1,2) r ON r.event_id = e.id
        LEFT JOIN (SELECT event_id, product_id, sum(quantity) AS alloc FROM allocations WHERE status <> 'released' GROUP BY 1,2) a
          ON a.event_id = r.event_id AND a.product_id = r.product_id
        WHERE e.organisation_id = ${org} AND e.status NOT IN ('closed','cancelled') AND e.start_at > now()
        GROUP BY e.id HAVING sum(greatest(r.req - coalesce(a.alloc,0),0)) > 0 ORDER BY e.start_at LIMIT 10`,
  ]);
  const tiles: [string, number, "ok" | "warn" | "bad" | "info", string][] = [
    ["Out at events", Number(stats.out), "info", "/inventory?status=out"],
    ["Overdue events", Number(stats.overdue), Number(stats.overdue) ? "bad" : "ok", "/events?status=overdue"],
    ["Awaiting inspection", Number(stats.awaiting_inspection), Number(stats.awaiting_inspection) ? "warn" : "ok", "/inventory?status=awaiting"],
    ["Awaiting put-away", Number(stats.awaiting_putaway), Number(stats.awaiting_putaway) ? "warn" : "ok", "/inventory?status=awaiting"],
    ["Not in home location", Number(stats.misplaced), Number(stats.misplaced) ? "warn" : "ok", "/inventory?status=misplaced"],
    ["Damaged / quarantined", Number(stats.quarantined), Number(stats.quarantined) ? "bad" : "ok", "/inventory?status=unavailable"],
    ["Missing", Number(stats.missing), Number(stats.missing) ? "bad" : "ok", "/inventory?status=unavailable"],
    ["Low consumables", Number(stats.low), Number(stats.low) ? "warn" : "ok", "/inventory?status=low"],
  ];
  return (
    <>
      <PageHeader
        title="Dashboard"
        actions={<>
          {can(user, "events.manage") && <LinkButton href="/events/new" variant="primary">Create event</LinkButton>}
          <LinkButton href="/inventory">Find equipment</LinkButton>
        </>}
      />
      <div className="grid gap-3 grid-cols-2 lg:grid-cols-4 mb-5">
        {tiles.map(([label, n, tone, href]) => (
          <Link key={label} href={href} className="bg-panel border border-line rounded-lg p-3 hover:border-brand">
            <div className="text-xs text-muted">{label}</div>
            <div className="flex items-center gap-2 mt-1"><span className="text-2xl font-semibold tabular-nums">{n}</span>{n > 0 && <Badge tone={tone}>{tone === "bad" ? "Action" : tone === "warn" ? "Attention" : "Info"}</Badge>}</div>
          </Link>
        ))}
      </div>
      <div className="grid gap-5 lg:grid-cols-2">
        <Panel title="Next 14 days" actions={<Link href="/events" className="text-sm underline">All events</Link>}>
          {upcoming.length ? (
            <ul className="divide-y divide-line">
              {upcoming.map((e) => (
                <li key={e.id} className="py-2 flex items-center justify-between gap-3">
                  <div>
                    <Link href={`/events/${e.id}`} className="font-medium hover:underline">{e.name}</Link>
                    <div className="text-xs text-muted">{e.reference} · {fmtDay(e.start_at)} {fmtTime(e.start_at)} · prep {fmtDay(e.prep_start)} {fmtTime(e.prep_start)}{e.venue ? ` · ${e.venue}` : ""}</div>
                  </div>
                  <Badge tone={EVENT_STATUS[e.status].tone}>{EVENT_STATUS[e.status].label}</Badge>
                </li>
              ))}
            </ul>
          ) : <Empty>No events in the next fortnight.</Empty>}
        </Panel>
        <Panel title="Upcoming equipment shortages">
          {shortages.length ? (
            <ul className="divide-y divide-line">
              {shortages.map((e) => (
                <li key={e.id} className="py-2 flex items-center justify-between gap-3">
                  <div><Link href={`/events/${e.id}?tab=kit`} className="font-medium hover:underline">{e.name}</Link>
                    <div className="text-xs text-muted">{e.reference} · {fmtDay(e.start_at)}</div></div>
                  <Badge tone="bad">{Number(e.short)} short</Badge>
                </li>
              ))}
            </ul>
          ) : <Empty>No shortages on upcoming events.</Empty>}
        </Panel>
      </div>
    </>
  );
}
