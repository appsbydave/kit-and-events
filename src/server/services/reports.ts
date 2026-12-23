/**
 * Reports. Read-only, calculated live from the ledger-backed tables; nothing
 * here changes stock. Each report returns display-ready rows (UK dates) that
 * the page, the print view and the CSV download all share.
 */
import { fmtDate, fmtDateTime, fmtQty } from "@/lib/format";
import { sql as rootSql } from "@/server/db";
import { peakDemand, round3 } from "./availability-core";
import type { Actor } from "./inventory";
import { parseRange } from "./reservations";

export type Column = { key: string; label: string; num?: boolean };
export type ReportRow = Record<string, string | number | null> & { _href?: string | null };
export type Report = { columns: Column[]; rows: ReportRow[]; note?: string };
export type ReportParams = { from?: string | null; to?: string | null };

/** Which date range each report takes (none, a future window, or a past window), with defaults in days from today. */
export const REPORTS = {
  availability: { title: "Availability", group: "Planning", range: [0, 30], description: "For each item: how many you own, how many are booked at the busiest point in the dates chosen, and how many are free." },
  shortages: { title: "Upcoming shortages", group: "Planning", range: null, description: "Upcoming events that still need equipment that hasn't been reserved." },
  by_location: { title: "Inventory by location", group: "Stock", range: null, description: "Where everything is right now, venue by venue, including what is away from its home." },
  low_stock: { title: "Low stock", group: "Stock", range: null, description: "Consumables and bulk items below their minimum stock level." },
  awaiting_putaway: { title: "Awaiting put-away", group: "Stock", range: null, description: "Returned equipment not yet confirmed back in its home location." },
  overdue: { title: "Overdue returns", group: "Events", range: null, description: "Equipment still out at events whose return date has passed." },
  missing: { title: "Missing equipment", group: "Problems", range: null, description: "Everything currently recorded as missing, with its issue reference." },
  damaged: { title: "Damaged and out of service", group: "Problems", range: null, description: "Quarantined equipment and returns waiting for inspection." },
  maintenance: { title: "Open maintenance", group: "Problems", range: null, description: "Open issues and repairs, who has them and how long they've been open." },
  utilisation: { title: "Utilisation", group: "History", range: [-90, 0], description: "How much each item was booked for events in the dates chosen, as a share of what you own." },
  movements: { title: "Movement history", group: "History", range: [-30, 0], description: "Every stock movement in the dates chosen (first 2,000)." },
  stocktakes: { title: "Stocktake results", group: "History", range: null, description: "Each stocktake with its counts, differences and how they were resolved." },
} as const satisfies Record<string, { title: string; group: string; range: readonly [number, number] | null; description: string }>;
export type ReportKind = keyof typeof REPORTS;

const STATE: Record<string, string> = {
  stored: "In store", picked: "Picked", dispatched: "Dispatched", in_transit: "In transit", awaiting_inspection: "Awaiting inspection",
  awaiting_putaway: "Awaiting put-away", quarantined: "Quarantined", missing: "Missing",
};
const dateOk = (s: string | null | undefined) => (s && /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : null);

/** ISO date (YYYY-MM-DD) `days` from today in London. */
export function londonDay(days: number, now = new Date()) {
  const d = new Date(now.getTime() + days * 86_400_000);
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/London" }).format(d);
}

export function resolveRange(kind: ReportKind, p: ReportParams) {
  const r = REPORTS[kind].range;
  if (!r) return null;
  let from = dateOk(p.from) ?? londonDay(r[0]);
  let to = dateOk(p.to) ?? londonDay(r[1]);
  if (to < from) [from, to] = [to, from];
  return { from, to };
}

export async function runReport(actor: Actor, kind: ReportKind, params: ReportParams = {}, sql = rootSql): Promise<Report> {
  const org = actor.organisationId;
  const range = resolveRange(kind, params);
  // Whole London days: from 00:00 on `from` to 00:00 the day after `to`.
  const [win] = range
    ? await sql<{ start: Date; end: Date }[]>`SELECT (${range.from}::date::timestamp AT TIME ZONE 'Europe/London') AS start,
        ((${range.to}::date + 1)::timestamp AT TIME ZONE 'Europe/London') AS end`
    : [null];

  switch (kind) {
    case "availability": {
      const products = await sql`
        SELECT p.id, p.code, p.name, p.unit, c.name AS category,
          CASE WHEN p.tracking_type = 'serialised'
            THEN (SELECT count(*) FROM assets x WHERE x.product_id = p.id AND x.retired_at IS NULL AND x.state NOT IN ('quarantined','missing'))
            ELSE (SELECT coalesce(sum(quantity),0) FROM stock_balances b WHERE b.product_id = p.id AND b.state NOT IN ('quarantined','missing')) END AS usable,
          CASE WHEN p.tracking_type = 'serialised'
            THEN (SELECT count(*) FROM assets x WHERE x.product_id = p.id AND x.retired_at IS NULL AND x.state IN ('quarantined','missing'))
            ELSE (SELECT coalesce(sum(quantity),0) FROM stock_balances b WHERE b.product_id = p.id AND b.state IN ('quarantined','missing')) END AS unavailable
        FROM products p LEFT JOIN categories c ON c.id = p.category_id
        WHERE p.organisation_id = ${org} AND NOT p.is_archived ORDER BY p.name`;
      const allocs = await sql<{ product_id: string; quantity: number; period: string }[]>`
        SELECT product_id, quantity, period::text AS period FROM allocations
        WHERE organisation_id = ${org} AND status <> 'released' AND period && tstzrange(${win!.start}, ${win!.end}, '[)')`;
      const byProduct = new Map<string, { start: Date; end: Date; quantity: number }[]>();
      for (const a of allocs) byProduct.set(a.product_id, [...(byProduct.get(a.product_id) ?? []), { ...parseRange(a.period), quantity: Number(a.quantity) }]);
      return {
        columns: [{ key: "name", label: "Equipment" }, { key: "category", label: "Category" }, { key: "usable", label: "Usable", num: true },
          { key: "booked", label: "Booked (peak)", num: true }, { key: "free", label: "Free", num: true }, { key: "short", label: "Over-booked by", num: true }, { key: "unavailable", label: "Damaged or missing", num: true }],
        rows: products.map((p) => {
          const usable = Number(p.usable), booked = peakDemand(byProduct.get(p.id) ?? [], win!);
          return { _href: `/inventory/${p.id}`, name: p.name, category: p.category, usable: fmtQty(usable, p.unit), booked: fmtQty(booked, p.unit),
            free: fmtQty(round3(Math.max(0, usable - booked)), p.unit),
            short: booked > usable ? fmtQty(round3(booked - usable), p.unit) : "", unavailable: Number(p.unavailable) ? fmtQty(p.unavailable, p.unit) : "" };
        }),
        note: "Booked is the most needed at any one moment across the dates, so two events on different days don't add together. Over-booked means reservations need more than you can currently use, for example because something reserved has since been damaged or gone missing.",
      };
    }
    case "shortages": {
      const r = await sql`
        SELECT e.id, e.reference, e.name AS event, e.start_at, e.shortage_acknowledged_at, p.name, p.unit, greatest(0, r.req - coalesce(b.quantity,0)) AS req, coalesce(a.alloc,0) AS alloc
        FROM events e
        JOIN (SELECT event_id, product_id, sum(quantity) AS req FROM event_requirements WHERE NOT is_optional GROUP BY 1,2) r ON r.event_id = e.id
        LEFT JOIN (SELECT event_id, product_id, sum(quantity) AS alloc FROM allocations WHERE status <> 'released' GROUP BY 1,2) a
          ON a.event_id = r.event_id AND a.product_id = r.product_id
        LEFT JOIN event_built_in b ON b.event_id = r.event_id AND b.product_id = r.product_id
        JOIN products p ON p.id = r.product_id
        WHERE e.organisation_id = ${org} AND e.status NOT IN ('closed','cancelled') AND e.end_at > now() AND r.req - coalesce(b.quantity,0) > coalesce(a.alloc,0)
        ORDER BY e.start_at, p.name`;
      return {
        columns: [{ key: "event", label: "Event" }, { key: "start", label: "Starts" }, { key: "name", label: "Equipment" },
          { key: "needed", label: "Needed", num: true }, { key: "reserved", label: "Reserved", num: true }, { key: "short", label: "Short", num: true }, { key: "ack", label: "Shortage accepted" }],
        rows: r.map((x) => ({ _href: `/events/${x.id}?tab=kit`, event: `${x.reference} ${x.event}`, start: fmtDateTime(x.start_at), name: x.name,
          needed: fmtQty(x.req, x.unit), reserved: fmtQty(x.alloc, x.unit), short: fmtQty(round3(Number(x.req) - Number(x.alloc)), x.unit),
          ack: x.shortage_acknowledged_at ? fmtDate(x.shortage_acknowledged_at) : "" })),
      };
    }
    case "by_location": {
      const r = await sql`
        WITH u AS (
          SELECT product_id, state::text AS state, quantity AS qty, current_location_id, home_location_id, custody_event_id FROM stock_balances WHERE organisation_id = ${org} AND quantity > 0
          UNION ALL SELECT product_id, state::text, 1, current_location_id, home_location_id, custody_event_id FROM assets WHERE organisation_id = ${org} AND retired_at IS NULL)
        SELECT coalesce(location_breadcrumb(u.current_location_id), CASE WHEN e.name IS NOT NULL THEN 'Event: ' || e.name ELSE 'No location (' || u.state || ')' END) AS place,
          p.id, p.name, p.unit, u.state, sum(u.qty) AS qty, count(*) FILTER (WHERE u.current_location_id IS DISTINCT FROM u.home_location_id) AS away
        FROM u JOIN products p ON p.id = u.product_id LEFT JOIN events e ON e.id = u.custody_event_id
        GROUP BY 1, p.id, p.name, p.unit, u.state ORDER BY 1, p.name`;
      return {
        columns: [{ key: "place", label: "Location" }, { key: "name", label: "Equipment" }, { key: "state", label: "Status" }, { key: "qty", label: "Quantity", num: true }, { key: "away", label: "Not its home" }],
        rows: r.map((x) => ({ _href: `/inventory/${x.id}`, place: x.place, name: x.name, state: STATE[x.state] ?? x.state, qty: fmtQty(x.qty, x.unit), away: Number(x.away) ? "Yes" : "" })),
      };
    }
    case "low_stock": {
      const r = await sql`
        SELECT p.id, p.name, p.unit, p.min_stock, coalesce(sum(b.quantity) FILTER (WHERE b.state = 'stored'), 0) AS stored
        FROM products p LEFT JOIN stock_balances b ON b.product_id = p.id
        WHERE p.organisation_id = ${org} AND p.min_stock IS NOT NULL AND NOT p.is_archived
        GROUP BY p.id HAVING coalesce(sum(b.quantity) FILTER (WHERE b.state = 'stored'), 0) < p.min_stock ORDER BY p.name`;
      return {
        columns: [{ key: "name", label: "Equipment" }, { key: "stored", label: "In store", num: true }, { key: "min", label: "Minimum", num: true }, { key: "need", label: "To reorder", num: true }],
        rows: r.map((x) => ({ _href: `/inventory/${x.id}`, name: x.name, stored: fmtQty(x.stored, x.unit), min: fmtQty(x.min_stock, x.unit), need: fmtQty(round3(Number(x.min_stock) - Number(x.stored)), x.unit) })),
      };
    }
    case "awaiting_putaway": {
      const r = await sql`
        WITH u AS (
          SELECT product_id, NULL::text AS asset_code, quantity AS qty, current_location_id, home_location_id, custody_event_id FROM stock_balances
            WHERE organisation_id = ${org} AND state = 'awaiting_putaway' AND quantity > 0
          UNION ALL SELECT product_id, asset_code, 1, current_location_id, home_location_id, custody_event_id FROM assets
            WHERE organisation_id = ${org} AND retired_at IS NULL AND state = 'awaiting_putaway')
        SELECT p.id, p.name, p.unit, u.asset_code, sum(u.qty) AS qty, location_breadcrumb(u.current_location_id) AS now_at, location_breadcrumb(u.home_location_id) AS home, e.name AS event
        FROM u JOIN products p ON p.id = u.product_id LEFT JOIN events e ON e.id = u.custody_event_id
        GROUP BY p.id, p.name, p.unit, u.asset_code, u.current_location_id, u.home_location_id, e.name ORDER BY home, p.name, u.asset_code`;
      return {
        columns: [{ key: "name", label: "Equipment" }, { key: "qty", label: "Quantity", num: true }, { key: "now_at", label: "Now at" }, { key: "home", label: "Goes back to" }, { key: "event", label: "From event" }],
        rows: r.map((x) => ({ _href: "/operations", name: x.asset_code ? `${x.name} ${x.asset_code}` : x.name, qty: fmtQty(x.qty, x.unit), now_at: x.now_at ?? "", home: x.home, event: x.event ?? "" })),
      };
    }
    case "overdue": {
      const r = await sql`
        SELECT e.id, e.reference, e.name AS event, e.return_due, p.name, p.unit, x.asset_code, e.leader_name AS contact_name,
          sum(a.qty_dispatched - a.qty_returned - a.qty_consumed - a.qty_missing) AS outstanding,
          floor(extract(epoch FROM now() - e.return_due) / 86400) AS days
        FROM allocations a JOIN events e ON e.id = a.event_id JOIN products p ON p.id = a.product_id LEFT JOIN assets x ON x.id = a.asset_id
        WHERE a.organisation_id = ${org} AND e.return_due < now() AND a.qty_dispatched > a.qty_returned + a.qty_consumed + a.qty_missing
        GROUP BY e.id, p.name, p.unit, x.asset_code
        UNION ALL
        SELECT e.id, e.reference, e.name, e.return_due, o.name, 'each', NULL, e.leader_name, o.quantity, floor(extract(epoch FROM now() - e.return_due) / 86400)
        FROM event_extras o JOIN events e ON e.id = o.event_id
        WHERE o.organisation_id = ${org} AND e.return_due < now() AND o.status = 'sent'
        ORDER BY return_due, name`;
      return {
        columns: [{ key: "event", label: "Event" }, { key: "due", label: "Was due back" }, { key: "days", label: "Days overdue", num: true },
          { key: "name", label: "Equipment" }, { key: "qty", label: "Still out", num: true }, { key: "contact", label: "Leader" }],
        rows: r.map((x) => ({ _href: `/events/${x.id}?tab=returns`, event: `${x.reference} ${x.event}`, due: fmtDateTime(x.return_due), days: Number(x.days),
          name: x.asset_code ? `${x.name} ${x.asset_code}` : x.name, qty: fmtQty(x.outstanding, x.unit), contact: x.contact_name ?? "" })),
        note: "Overdue is based on the event's return date. Nothing is marked returned until it is actually checked in.",
      };
    }
    case "missing":
    case "damaged": {
      const states = kind === "missing" ? ["missing"] : ["quarantined", "awaiting_inspection"];
      const r = await sql`
        WITH u AS (
          SELECT product_id, NULL::uuid AS asset_id, state::text AS state, quantity AS qty, current_location_id, home_location_id FROM stock_balances
            WHERE organisation_id = ${org} AND state::text = ANY(${states}) AND quantity > 0
          UNION ALL SELECT product_id, id, state::text, 1, current_location_id, home_location_id FROM assets
            WHERE organisation_id = ${org} AND retired_at IS NULL AND state::text = ANY(${states}))
        SELECT p.id, p.name, p.unit, x.asset_code, u.state, sum(u.qty) AS qty, location_breadcrumb(u.current_location_id) AS now_at, location_breadcrumb(u.home_location_id) AS home,
          (SELECT string_agg(i.reference, ', ' ORDER BY i.reference) FROM issues i WHERE i.product_id = u.product_id AND i.home_location_id = u.home_location_id
             AND (u.asset_id IS NULL OR i.asset_id = u.asset_id) AND i.status NOT IN ('resolved','written_off') AND i.held_state::text = CASE WHEN u.state = 'missing' THEN 'missing' ELSE 'quarantined' END) AS issues
        FROM u JOIN products p ON p.id = u.product_id LEFT JOIN assets x ON x.id = u.asset_id
        GROUP BY p.id, p.name, p.unit, x.asset_code, u.state, u.current_location_id, u.home_location_id, u.product_id, u.asset_id ORDER BY p.name, x.asset_code`;
      return {
        columns: [{ key: "name", label: "Equipment" }, { key: "state", label: "Status" }, { key: "qty", label: "Quantity", num: true },
          ...(kind === "damaged" ? [{ key: "now_at", label: "Held at" }] : []), { key: "home", label: "Home" }, { key: "issues", label: "Issue" }],
        rows: r.map((x) => ({ _href: `/inventory/${x.id}`, name: x.asset_code ? `${x.name} ${x.asset_code}` : x.name, state: STATE[x.state], qty: fmtQty(x.qty, x.unit),
          now_at: x.now_at ?? "", home: x.home, issues: x.issues ?? "" })),
      };
    }
    case "maintenance": {
      const r = await sql`
        SELECT i.id, i.reference, i.kind, i.severity, i.status, p.name, x.asset_code, i.quantity, p.unit, u.display_name AS assignee, i.expected_completion, i.reported_at,
          floor(extract(epoch FROM now() - i.reported_at) / 86400) AS age
        FROM issues i JOIN products p ON p.id = i.product_id LEFT JOIN assets x ON x.id = i.asset_id LEFT JOIN users u ON u.id = i.assigned_to
        WHERE i.organisation_id = ${org} AND i.status NOT IN ('resolved','written_off') ORDER BY i.reported_at`;
      const label = (s: string) => s.replace(/_/g, " ").replace(/^./, (c) => c.toUpperCase());
      return {
        columns: [{ key: "ref", label: "Issue" }, { key: "name", label: "Equipment" }, { key: "kind", label: "Problem" }, { key: "severity", label: "Severity" },
          { key: "status", label: "Status" }, { key: "assignee", label: "Assigned to" }, { key: "due", label: "Expected back" }, { key: "age", label: "Days open", num: true }],
        rows: r.map((x) => ({ _href: `/issues/${x.id}`, ref: x.reference, name: x.asset_code ? `${x.name} ${x.asset_code}` : `${x.name} × ${fmtQty(x.quantity, x.unit)}`,
          kind: label(x.kind), severity: label(x.severity), status: label(x.status), assignee: x.assignee ?? "", due: x.expected_completion ? fmtDate(x.expected_completion) : "", age: Number(x.age) })),
      };
    }
    case "utilisation": {
      const hours = (win!.end.getTime() - win!.start.getTime()) / 3_600_000;
      const r = await sql`
        SELECT p.id, p.name, p.unit,
          CASE WHEN p.tracking_type = 'serialised' THEN (SELECT count(*) FROM assets x WHERE x.product_id = p.id AND x.retired_at IS NULL)
            ELSE (SELECT coalesce(sum(quantity),0) FROM stock_balances b WHERE b.product_id = p.id) END AS owned,
          count(DISTINCT a.event_id) AS events,
          coalesce(sum(a.quantity * extract(epoch FROM (least(upper(a.period), ${win!.end}::timestamptz) - greatest(lower(a.period), ${win!.start}::timestamptz))) / 3600), 0) AS unit_hours
        FROM products p LEFT JOIN allocations a ON a.product_id = p.id AND a.status <> 'released' AND a.period && tstzrange(${win!.start}, ${win!.end}, '[)')
        WHERE p.organisation_id = ${org} AND NOT p.is_archived GROUP BY p.id ORDER BY p.name`;
      return {
        columns: [{ key: "name", label: "Equipment" }, { key: "owned", label: "Owned", num: true }, { key: "events", label: "Events", num: true }, { key: "pct", label: "Booked time", num: true }],
        rows: r.map((x) => {
          const cap = Number(x.owned) * hours;
          return { _href: `/inventory/${x.id}`, name: x.name, owned: fmtQty(x.owned, x.unit), events: Number(x.events),
            pct: cap > 0 ? `${Math.round((Number(x.unit_hours) / cap) * 100)}%` : "" };
        }).sort((a, b) => parseInt(String(b.pct) || "0") - parseInt(String(a.pct) || "0")),
        note: "Booked time counts each reservation from prep start to its return turnaround, as a share of everything you own for the whole period.",
      };
    }
    case "movements": {
      const r = await sql`
        SELECT m.occurred_at, m.movement_type, p.name, p.unit, x.asset_code, m.quantity, m.from_state, location_breadcrumb(m.from_location_id) AS from_loc,
          m.to_state, location_breadcrumb(m.to_location_id) AS to_loc, e.reference AS event_ref, m.reason, u.display_name
        FROM inventory_movements m JOIN products p ON p.id = m.product_id LEFT JOIN assets x ON x.id = m.asset_id
        LEFT JOIN events e ON e.id = m.event_id JOIN users u ON u.id = m.user_id
        WHERE m.organisation_id = ${org} AND m.occurred_at >= ${win!.start} AND m.occurred_at < ${win!.end}
        ORDER BY m.occurred_at DESC, m.created_at DESC LIMIT 2000`;
      const where = (s: string | null, l: string | null) => [s ? STATE[s] ?? s : null, l].filter(Boolean).join(", ");
      return {
        columns: [{ key: "when", label: "When" }, { key: "type", label: "Movement" }, { key: "name", label: "Equipment" }, { key: "qty", label: "Qty", num: true },
          { key: "from", label: "From" }, { key: "to", label: "To" }, { key: "event", label: "Event" }, { key: "reason", label: "Reason" }, { key: "by", label: "By" }],
        rows: r.map((x) => ({ when: fmtDateTime(x.occurred_at), type: String(x.movement_type).replace(/_/g, " "), name: x.asset_code ? `${x.name} ${x.asset_code}` : x.name,
          qty: fmtQty(x.quantity, x.unit), from: where(x.from_state, x.from_loc), to: where(x.to_state, x.to_loc), event: x.event_ref ?? "", reason: x.reason ?? "", by: x.display_name })),
      };
    }
    case "stocktakes": {
      const r = await sql`
        SELECT s.id, s.reference, s.status, location_breadcrumb(s.location_id) AS area, s.started_at, s.reconciled_at,
          count(l.id) AS lines, count(l.id) FILTER (WHERE l.counted IS DISTINCT FROM l.expected AND l.counted IS NOT NULL) AS differences,
          count(l.id) FILTER (WHERE l.outcome = 'adjusted') AS adjusted, count(l.id) FILTER (WHERE l.outcome = 'marked_missing') AS marked_missing,
          count(l.id) FILTER (WHERE l.outcome = 'accepted_no_change') AS accepted
        FROM stocktakes s LEFT JOIN stocktake_lines l ON l.stocktake_id = s.id
        WHERE s.organisation_id = ${org} GROUP BY s.id ORDER BY s.started_at DESC`;
      const status: Record<string, string> = { counting: "Counting", submitted: "Waiting for reconciliation", reconciled: "Reconciled", cancelled: "Cancelled" };
      return {
        columns: [{ key: "ref", label: "Stocktake" }, { key: "area", label: "Area" }, { key: "status", label: "Status" }, { key: "started", label: "Started" },
          { key: "lines", label: "Lines", num: true }, { key: "differences", label: "Differences", num: true }, { key: "adjusted", label: "Adjusted", num: true },
          { key: "missing", label: "Marked missing", num: true }, { key: "accepted", label: "Kept as recorded", num: true }, { key: "reconciled", label: "Reconciled" }],
        rows: r.map((x) => ({ _href: `/stocktakes/${x.id}`, ref: x.reference, area: x.area, status: status[x.status], started: fmtDateTime(x.started_at),
          lines: Number(x.lines), differences: Number(x.differences), adjusted: Number(x.adjusted), missing: Number(x.marked_missing), accepted: Number(x.accepted),
          reconciled: x.reconciled_at ? fmtDateTime(x.reconciled_at) : "" })),
        note: "Line-by-line counts are in Import & export → Stocktake results.",
      };
    }
  }
}
