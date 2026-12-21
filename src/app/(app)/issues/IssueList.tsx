import Link from "next/link";
import { Badge, Empty, type Tone } from "@/components/ui";
import { fmtDate, fmtQty } from "@/lib/format";
import { KIND_LABELS, STATUS_LABELS, type IssueKind } from "@/server/services/issues";

export interface IssueListRow {
  id: string; reference: string; kind: IssueKind; severity: string; status: string; description: string; quantity: number;
  product_id: string; product_name: string; unit: string; asset_code: string | null; event_id: string | null; event_name: string | null;
  held_state: string | null; stock_crumb: string | null; assignee: string | null; reported_at: Date; expected_completion: Date | null;
}

export const ISSUE_LIST_SQL_COLUMNS = `i.id, i.reference, i.kind, i.severity, i.status, i.description, i.quantity::float8 AS quantity,
  i.product_id, p.name AS product_name, p.unit, x.asset_code, i.event_id, e.name AS event_name, i.held_state,
  location_breadcrumb(i.stock_location_id) AS stock_crumb, u.display_name AS assignee, i.reported_at, i.expected_completion`;
export const ISSUE_LIST_SQL_FROM = `issues i JOIN products p ON p.id = i.product_id LEFT JOIN assets x ON x.id = i.asset_id
  LEFT JOIN events e ON e.id = i.event_id LEFT JOIN users u ON u.id = i.assigned_to`;

const SEVERITY_TONE: Record<string, Tone> = { low: "off", medium: "warn", high: "bad", unsafe: "bad" };
export const STATUS_TONE: Record<string, Tone> = { open: "bad", in_repair: "warn", awaiting_parts: "warn", resolved: "ok", written_off: "off" };

export function IssueList({ rows, showProduct = true, empty = "No issues." }: { rows: IssueListRow[]; showProduct?: boolean; empty?: string }) {
  if (!rows.length) return <Empty>{empty}</Empty>;
  return (
    <div className="overflow-x-auto -m-4"><table className="tbl">
      <thead><tr><th>Issue</th>{showProduct && <th>Equipment</th>}<th>Problem</th><th>Status</th><th>Where</th><th>Reported</th></tr></thead>
      <tbody>{rows.map((i) => (
        <tr key={i.id}>
          <td><Link href={`/issues/${i.id}`} className="font-mono underline">{i.reference}</Link></td>
          {showProduct && <td><Link href={`/inventory/${i.product_id}`} className="hover:underline font-medium">{i.product_name}</Link>
            <div className="text-xs text-muted">{i.asset_code ? <span className="font-mono">{i.asset_code}</span> : fmtQty(i.quantity, i.unit)}</div></td>}
          <td className="max-w-xs"><Badge tone={SEVERITY_TONE[i.severity]}>{KIND_LABELS[i.kind]}{i.severity === "unsafe" && i.kind !== "unsafe" ? " · unsafe" : ""}</Badge>
            <div className="text-sm mt-0.5">{i.description}</div>
            {i.event_name && <div className="text-xs text-muted">Event: <Link href={`/events/${i.event_id}?tab=issues`} className="underline">{i.event_name}</Link></div>}</td>
          <td><Badge tone={STATUS_TONE[i.status]}>{STATUS_LABELS[i.status]}</Badge>
            {i.assignee && <div className="text-xs text-muted">{i.assignee}</div>}
            {i.expected_completion && <div className="text-xs text-muted">Due {fmtDate(i.expected_completion)}</div>}</td>
          <td className="text-sm">{i.held_state === "missing" ? "Missing" : i.stock_crumb ?? <span className="text-muted">Not held</span>}</td>
          <td className="text-sm whitespace-nowrap">{fmtDate(i.reported_at)}</td>
        </tr>
      ))}</tbody>
    </table></div>
  );
}
