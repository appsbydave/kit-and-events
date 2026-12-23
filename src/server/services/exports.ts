/**
 * CSV exports. Read-only. Dates are UK format (DD/MM/YYYY HH:mm, London time).
 * Every export is recorded in the audit log.
 */
import { fmtDate, fmtDateTime } from "@/lib/format";
import { sql as rootSql } from "@/server/db";
import type { Actor } from "./inventory";
import { audit } from "./reservations";

export const EXPORTS = {
  inventory: "Equipment inventory (totals by item)",
  balances: "Current stock balances (where everything is)",
  assets: "Individual assets",
  locations: "Locations",
  requirements: "Event equipment requirements",
  reservations: "Reservations",
  outstanding: "Outstanding equipment (out at events)",
  issues: "Missing and damaged equipment / maintenance records",
  movements: "Equipment movement history",
  stocktakes: "Stocktake results (every counted line)",
} as const;
export type ExportKind = keyof typeof EXPORTS;

const d = (v: Date | string | null) => (v ? fmtDateTime(v) : "");
const day = (v: Date | string | null) => (v ? fmtDate(v) : "");

export async function exportRows(actor: Actor, kind: ExportKind, sql = rootSql): Promise<{ headers: string[]; rows: unknown[][] }> {
  const org = actor.organisationId;
  let out: { headers: string[]; rows: unknown[][] };
  switch (kind) {
    case "inventory": {
      const r = await sql`
        SELECT p.code, p.name, p.tracking_type, c.name AS category, p.unit,
          coalesce(a.n, b.total, 0) AS total, coalesce(a.stored, b.stored, 0) AS in_store, coalesce(a.quarantined, b.quarantined, 0) AS out_of_service,
          coalesce(a.missing, b.missing, 0) AS missing, p.is_archived
        FROM products p LEFT JOIN categories c ON c.id = p.category_id
        LEFT JOIN (SELECT product_id, count(*) AS n, count(*) FILTER (WHERE state = 'stored') AS stored,
                     count(*) FILTER (WHERE state = 'quarantined') AS quarantined, count(*) FILTER (WHERE state = 'missing') AS missing
                   FROM assets WHERE retired_at IS NULL GROUP BY 1) a ON a.product_id = p.id
        LEFT JOIN (SELECT product_id, sum(quantity) AS total, sum(quantity) FILTER (WHERE state = 'stored') AS stored,
                     sum(quantity) FILTER (WHERE state = 'quarantined') AS quarantined, sum(quantity) FILTER (WHERE state = 'missing') AS missing
                   FROM stock_balances GROUP BY 1) b ON b.product_id = p.id
        WHERE p.organisation_id = ${org} ORDER BY lower(p.name)`;
      out = { headers: ["code", "name", "tracking", "category", "unit", "total", "in_store", "out_of_service", "missing", "archived"],
        rows: r.map((x) => [x.code, x.name, x.tracking_type, x.category, x.unit, x.total, x.in_store, x.out_of_service, x.missing, x.is_archived ? "yes" : "no"]) };
      break;
    }
    case "balances": {
      const r = await sql`
        SELECT p.code, p.name, NULL AS asset_code, location_breadcrumb(b.home_location_id) AS home, location_breadcrumb(b.current_location_id) AS here,
          b.state, e.name AS event, b.quantity
        FROM stock_balances b JOIN products p ON p.id = b.product_id LEFT JOIN events e ON e.id = b.custody_event_id
        WHERE b.organisation_id = ${org}
        UNION ALL
        SELECT p.code, p.name, x.asset_code, location_breadcrumb(x.home_location_id), location_breadcrumb(x.current_location_id), x.state, e.name, 1
        FROM assets x JOIN products p ON p.id = x.product_id LEFT JOIN events e ON e.id = x.custody_event_id
        WHERE x.organisation_id = ${org} AND x.retired_at IS NULL
        ORDER BY 2, 4, 3`;
      out = { headers: ["code", "name", "asset_tag", "home_location", "current_location", "status", "event", "quantity"],
        rows: r.map((x) => [x.code, x.name, x.asset_code, x.home, x.here, x.state, x.event, x.quantity]) };
      break;
    }
    case "assets": {
      const r = await sql`
        SELECT p.code, p.name, x.asset_code, x.serial_number, x.barcode, location_breadcrumb(x.home_location_id) AS home,
          location_breadcrumb(x.current_location_id) AS here, x.state, x.condition, x.purchase_date, x.retired_at, x.retired_reason
        FROM assets x JOIN products p ON p.id = x.product_id WHERE x.organisation_id = ${org} ORDER BY lower(p.name), x.asset_code`;
      out = { headers: ["code", "name", "asset_tag", "serial_number", "barcode", "home_location", "current_location", "status", "condition", "purchase_date", "retired", "retired_reason"],
        rows: r.map((x) => [x.code, x.name, x.asset_code, x.serial_number, x.barcode, x.home, x.here, x.state, x.condition, day(x.purchase_date), d(x.retired_at), x.retired_reason]) };
      break;
    }
    case "locations": {
      const r = await sql`SELECT location_breadcrumb(id) AS path, type, code, description, is_archived FROM locations WHERE organisation_id = ${org} ORDER BY location_route_key(id)`;
      out = { headers: ["path", "type", "code", "description", "archived"], rows: r.map((x) => [x.path.replace(/ → /g, " > "), x.type, x.code, x.description, x.is_archived ? "yes" : "no"]) };
      break;
    }
    case "requirements": {
      const r = await sql`
        SELECT e.reference, e.name AS event, e.start_at, e.end_at, e.status, p.code, p.name, r.quantity, r.source::text AS source, r.source_label, r.is_optional, r.notes
        FROM event_requirements r JOIN events e ON e.id = r.event_id JOIN products p ON p.id = r.product_id
        WHERE e.organisation_id = ${org}
        UNION ALL
        SELECT e.reference, e.name, e.start_at, e.end_at, e.status, NULL, x.name, x.quantity, 'one-off', NULL, false,
          'Collect from ' || coalesce(location_breadcrumb(x.location_id), x.location_text)
        FROM event_extras x JOIN events e ON e.id = x.event_id WHERE e.organisation_id = ${org}
        ORDER BY start_at, reference, name`;
      out = { headers: ["event_ref", "event", "start", "end", "event_status", "code", "name", "quantity", "source", "from_kit_or_template", "optional", "notes"],
        rows: r.map((x) => [x.reference, x.event, d(x.start_at), d(x.end_at), x.status, x.code, x.name, x.quantity, x.source, x.source_label, x.is_optional ? "yes" : "no", x.notes]) };
      break;
    }
    case "reservations":
    case "outstanding": {
      const r = await sql`
        SELECT e.reference, e.name AS event, e.start_at, e.end_at, p.code, p.name, x.asset_code, location_breadcrumb(a.pool_location_id) AS home,
          a.status, a.quantity, a.qty_picked, a.qty_dispatched, a.qty_returned, a.qty_put_away, a.qty_consumed, a.qty_missing, a.qty_damaged,
          a.qty_dispatched - a.qty_returned - a.qty_consumed - a.qty_missing AS outstanding
        FROM allocations a JOIN events e ON e.id = a.event_id JOIN products p ON p.id = a.product_id LEFT JOIN assets x ON x.id = a.asset_id
        WHERE a.organisation_id = ${org} AND (${kind} = 'reservations' OR a.qty_dispatched - a.qty_returned - a.qty_consumed - a.qty_missing > 0)
        ORDER BY e.start_at, e.reference, lower(p.name)`;
      out = { headers: ["event_ref", "event", "start", "end", "code", "name", "asset_tag", "home_location", "status", "reserved", "picked", "dispatched", "returned", "put_away", "consumed", "missing", "damaged", "outstanding"],
        rows: r.map((x) => [x.reference, x.event, d(x.start_at), d(x.end_at), x.code, x.name, x.asset_code, x.home, x.status, x.quantity, x.qty_picked, x.qty_dispatched, x.qty_returned, x.qty_put_away, x.qty_consumed, x.qty_missing, x.qty_damaged, x.outstanding]) };
      break;
    }
    case "issues": {
      const r = await sql`
        SELECT i.reference, i.kind, i.severity, i.status, p.code, p.name, x.asset_code, i.quantity, i.description, e.reference AS event_ref,
          location_breadcrumb(i.stock_location_id) AS held_at, rep.display_name AS reported_by, i.reported_at, asg.display_name AS assigned_to,
          i.expected_completion, i.resolved_at, i.resolution_notes
        FROM issues i JOIN products p ON p.id = i.product_id LEFT JOIN assets x ON x.id = i.asset_id LEFT JOIN events e ON e.id = i.event_id
        JOIN users rep ON rep.id = i.reported_by LEFT JOIN users asg ON asg.id = i.assigned_to
        WHERE i.organisation_id = ${org} ORDER BY i.reported_at DESC`;
      out = { headers: ["issue", "problem", "severity", "status", "code", "name", "asset_tag", "quantity", "description", "event_ref", "held_at", "reported_by", "reported", "assigned_to", "expected_completion", "closed", "resolution"],
        rows: r.map((x) => [x.reference, x.kind, x.severity, x.status, x.code, x.name, x.asset_code, x.quantity, x.description, x.event_ref, x.held_at, x.reported_by, d(x.reported_at), x.assigned_to, day(x.expected_completion), d(x.resolved_at), x.resolution_notes]) };
      break;
    }
    case "movements": {
      const r = await sql`
        SELECT m.occurred_at, m.movement_type, p.code, p.name, x.asset_code, m.quantity, m.from_state, location_breadcrumb(m.from_location_id) AS from_loc,
          m.to_state, location_breadcrumb(m.to_location_id) AS to_loc, e.reference AS event_ref, i.reference AS issue_ref, m.reason, u.display_name
        FROM inventory_movements m JOIN products p ON p.id = m.product_id LEFT JOIN assets x ON x.id = m.asset_id
        LEFT JOIN events e ON e.id = m.event_id LEFT JOIN issues i ON i.id = m.issue_id JOIN users u ON u.id = m.user_id
        WHERE m.organisation_id = ${org} ORDER BY m.occurred_at DESC, m.created_at DESC LIMIT 100000`;
      out = { headers: ["when", "movement", "code", "name", "asset_tag", "quantity", "from_status", "from_location", "to_status", "to_location", "event_ref", "issue_ref", "reason", "by"],
        rows: r.map((x) => [d(x.occurred_at), x.movement_type, x.code, x.name, x.asset_code, x.quantity, x.from_state, x.from_loc, x.to_state, x.to_loc, x.event_ref, x.issue_ref, x.reason, x.display_name]) };
      break;
    }
    case "stocktakes": {
      const r = await sql`
        SELECT s.reference, s.status, location_breadcrumb(s.location_id) AS area, s.started_at, p.code, p.name, x.asset_code,
          location_breadcrumb(l.location_id) AS place, location_breadcrumb(l.home_location_id) AS home, l.expected, l.counted,
          l.counted - l.expected AS difference, l.note, l.outcome, l.outcome_note, s.reconciled_at
        FROM stocktake_lines l JOIN stocktakes s ON s.id = l.stocktake_id JOIN products p ON p.id = l.product_id LEFT JOIN assets x ON x.id = l.asset_id
        WHERE s.organisation_id = ${org} ORDER BY s.started_at DESC, place, p.name, x.asset_code NULLS FIRST`;
      out = { headers: ["stocktake", "status", "area", "started", "code", "name", "asset_tag", "location", "home", "expected", "counted", "difference", "count_note", "outcome", "decision_note", "reconciled"],
        rows: r.map((x) => [x.reference, x.status, x.area, d(x.started_at), x.code, x.name, x.asset_code, x.place, x.home, x.expected, x.counted, x.difference, x.note, x.outcome, x.outcome_note, d(x.reconciled_at)]) };
      break;
    }
  }
  await audit(sql, actor, "export", null, `export.${kind}`, `Exported ${EXPORTS[kind]} (${out.rows.length} rows)`);
  return out;
}
