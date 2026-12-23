import { sql as rootSql } from "@/server/db";
import type { Permission, SiteScope } from "@/server/permissions";

export type JobKind = "return" | "pick" | "send" | "kit_list" | "put_away" | "close" | "problems";

export interface Job {
  kind: JobKind;
  /** Plain sentence: what to do. */
  title: string;
  detail: string;
  /** The words on the button when this is the next job. */
  action: string;
  href: string;
  overdue: boolean;
  /** When it has to be done by; null when there is no deadline. */
  at: Date | null;
  atLabel: string;
  progress: { done: number; total: number } | null;
}

interface EventRow {
  id: string; name: string; status: string; site_id: string | null; venue_site_id: string | null;
  start_at: Date; prep_start: Date; due: Date; ended: boolean; overdue: boolean; pick_soon: boolean; plan_soon: boolean;
  lines: number; picked: number; unsent: number; out: number; sent: number; short: number; next_stop: string | null;
}

const plural = (n: number, one: string, many = one + "s") => `${n} ${n === 1 ? one : many}`;

/**
 * What needs doing, most pressing first, limited to what this person may do.
 * Everything is worked out live from reservations and stock; nothing is stored.
 */
export async function homeJobs(organisationId: string, may: (perm: Permission, site?: SiteScope) => boolean, sql = rootSql): Promise<Job[]> {
  const [events, stock, issues] = await Promise.all([
    sql<EventRow[]>`
      SELECT e.id, e.name, e.status::text AS status, e.site_id, e.venue_site_id, e.start_at, e.prep_start, coalesce(e.return_due, e.end_at) AS due,
        e.end_at < now() AS ended, coalesce(e.return_due, e.end_at) < now() AS overdue,
        e.start_at < now() + interval '7 days' AS pick_soon,
        e.start_at > now() AND e.prep_start < now() + interval '14 days' AS plan_soon,
        coalesce(a.lines, 0)::int AS lines, coalesce(a.picked, 0)::int AS picked, coalesce(a.unsent, 0)::int AS unsent,
        coalesce(a.out, 0)::int AS out, coalesce(a.sent, 0)::int AS sent, coalesce(s.short, 0)::int AS short,
        coalesce((SELECT l.name FROM allocations n LEFT JOIN assets x ON x.id = n.asset_id
           JOIN locations l ON l.id = coalesce(x.current_location_id, n.pool_location_id)
         WHERE n.event_id = e.id AND n.status <> 'released' AND n.qty_picked < n.quantity
         ORDER BY location_route_key(l.id) LIMIT 1),
         (SELECT coalesce(l.name, x.location_text) FROM event_extras x LEFT JOIN locations l ON l.id = x.location_id
          WHERE x.event_id = e.id AND x.status = 'needed' AND (x.location_id IS NOT NULL OR x.location_text IS NOT NULL)
          ORDER BY location_route_key(l.id) NULLS LAST, x.created_at LIMIT 1)) AS next_stop
      FROM events e
      LEFT JOIN LATERAL (
        SELECT count(*) FILTER (WHERE status <> 'released') AS lines,
          count(*) FILTER (WHERE status <> 'released' AND qty_picked >= quantity) AS picked,
          count(*) FILTER (WHERE qty_picked > qty_dispatched) AS unsent,
          count(*) FILTER (WHERE qty_dispatched > 0) AS sent,
          count(*) FILTER (WHERE qty_dispatched > qty_returned + qty_consumed + qty_missing) AS out
        FROM (
          SELECT status::text AS status, quantity, qty_picked, qty_dispatched, qty_returned, qty_consumed, qty_missing FROM allocations WHERE event_id = e.id
          UNION ALL SELECT status, quantity, qty_picked, qty_dispatched, qty_returned, qty_consumed, qty_missing FROM event_extra_progress WHERE event_id = e.id) al) a ON true
      LEFT JOIN LATERAL (
        SELECT count(*) AS short FROM (
          SELECT r.product_id, sum(r.quantity) AS req FROM event_requirements r WHERE r.event_id = e.id AND NOT r.is_optional GROUP BY 1) q
        WHERE q.req - coalesce((SELECT b.quantity FROM event_built_in b WHERE b.event_id = e.id AND b.product_id = q.product_id), 0)
          > coalesce((SELECT sum(quantity) FROM allocations x WHERE x.event_id = e.id AND x.product_id = q.product_id AND x.status <> 'released'), 0)) s ON true
      WHERE e.organisation_id = ${organisationId} AND e.status NOT IN ('closed', 'cancelled')
      ORDER BY e.start_at`,
    // Kit back from an event belongs to that event's sites; anything else to the site it's at.
    sql<{ qty: number; event: string | null; sites: (string | null)[] }[]>`
      SELECT sum(u.qty) AS qty, e.name AS event, CASE WHEN e.id IS NULL THEN ARRAY[l.site_id] ELSE ARRAY[e.site_id, e.venue_site_id] END AS sites
      FROM (SELECT quantity AS qty, custody_event_id, current_location_id FROM stock_balances
              WHERE organisation_id = ${organisationId} AND state IN ('awaiting_putaway', 'awaiting_inspection') AND quantity > 0
            UNION ALL SELECT 1, custody_event_id, current_location_id FROM assets
              WHERE organisation_id = ${organisationId} AND state IN ('awaiting_putaway', 'awaiting_inspection') AND retired_at IS NULL) u
      LEFT JOIN events e ON e.id = u.custody_event_id LEFT JOIN locations l ON l.id = u.current_location_id
      GROUP BY e.id, e.name, 3 ORDER BY e.name`,
    sql<{ open: number; site_id: string | null }[]>`
      SELECT count(*)::int AS open, l.site_id FROM issues i LEFT JOIN locations l ON l.id = coalesce(i.stock_location_id, i.home_location_id)
      WHERE i.organisation_id = ${organisationId} AND i.status NOT IN ('resolved', 'written_off') GROUP BY l.site_id`,
  ]);

  const timed: Job[] = [];
  const untimed: Job[] = [];
  for (const e of events) {
    const at = [e.site_id, e.venue_site_id];
    const base = { overdue: false, progress: null };
    if (e.out > 0) {
      // Kit still at an event isn't a job until the event has finished.
      if (e.ended && may("ops.return", at)) {
        timed.push({ ...base, kind: "return", title: `Check in kit from ${e.name}`, detail: `${plural(e.out, "line")} still out`, action: "Check kit in",
          href: `/events/${e.id}?tab=returns`, overdue: e.overdue, at: e.due, atLabel: e.overdue ? "Was due" : "Due back", progress: { done: e.sent - e.out, total: e.sent } });
      }
    } else if (e.status === "reconciliation" && may("events.manage", at)) {
      untimed.push({ ...base, kind: "close", title: `Finish off ${e.name}`, detail: "Check nothing is outstanding, then close it", action: "Check and close",
        href: `/events/${e.id}?tab=returns`, at: null, atLabel: "" });
    }
    if (e.ended) continue;
    const toPick = e.lines - e.picked;
    if (e.status !== "draft" && e.pick_soon && toPick > 0 && may("ops.pick", at)) {
      timed.push({ ...base, kind: "pick", title: `Pick kit for ${e.name}`,
        detail: `${e.picked} of ${e.lines} picked${e.next_stop ? `. ${e.picked ? "Next stop" : "First stop"}: ${e.next_stop}` : ""}`,
        action: e.picked ? "Carry on picking" : "Start picking", href: `/events/${e.id}?tab=pick`, at: e.start_at, atLabel: "Starts", progress: { done: e.picked, total: e.lines } });
    } else if (toPick === 0 && e.unsent > 0 && may("ops.dispatch", at)) {
      timed.push({ ...base, kind: "send", title: `Send out kit for ${e.name}`, detail: `${plural(e.unsent, "line")} picked and ready to go`, action: "Send it out",
        href: `/events/${e.id}?tab=pick`, at: e.start_at, atLabel: "Starts" });
    }
    if (e.plan_soon && (e.short > 0 || e.status === "draft") && may("events.manage", at)) {
      timed.push({ ...base, kind: "kit_list", title: `Finish the kit list for ${e.name}`, detail: e.short ? `${plural(e.short, "item")} not fully reserved yet` : "Not confirmed yet",
        action: "Open the kit list", href: `/events/${e.id}?tab=kit`, at: e.start_at, atLabel: "Starts" });
    }
  }
  timed.sort((a, b) => Number(b.overdue) - Number(a.overdue) || a.at!.getTime() - b.at!.getTime());

  const back = stock.filter((s) => may("ops.putaway", s.sites));
  const from = [...new Set(back.flatMap((s) => s.event ?? []))];
  const waiting = back.reduce((n, s) => n + Number(s.qty), 0);
  if (waiting > 0) {
    untimed.unshift({ kind: "put_away", title: `Put away ${plural(waiting, "item")}`, detail: from.length === 1 ? `Back from ${from[0]}` : "Back in store, not yet on the shelf",
      action: "Put kit away", href: "/operations#put-away", overdue: false, at: null, atLabel: "", progress: null });
  }
  const problems = issues.filter((i) => may("issues.manage", i.site_id)).reduce((n, i) => n + i.open, 0);
  if (problems > 0) {
    untimed.push({ kind: "problems", title: `Look at ${plural(problems, "problem")}`, detail: "Damaged, faulty or missing kit", action: "See the problems",
      href: "/issues", overdue: false, at: null, atLabel: "", progress: null });
  }
  return [...timed, ...untimed];
}
