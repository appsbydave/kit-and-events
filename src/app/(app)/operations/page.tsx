import Link from "next/link";
import type { ReactNode } from "react";
import { Badge, EVENT_STATUS, Empty, PageHeader, Panel } from "@/components/ui";
import { fmtDateTime, fmtQty } from "@/lib/format";
import { pageUser } from "@/server/auth/page";
import { sql } from "@/server/db";

export const metadata = { title: "Pick & return" };

interface EvRow {
  id: string; name: string; reference: string; status: string; start_at: Date; end_at: Date; return_due: Date | null; prep_start: Date | null;
  lines: number; to_pick: number; picked_unsent: number; out: number; starts_soon: boolean; overdue: boolean;
}
interface StockRow { product_id: string; name: string; code: string; unit: string; asset_code: string | null; qty: number; home: string; here: string; event_id: string | null; event_name: string | null }

const n = (v: unknown) => Number(v);

/** Store-room workspace: what needs doing next across all events. Read-only; actions happen on each event. */
export default async function OperationsPage() {
  const user = await pageUser("events.view");
  const org = user.organisationId;

  const [events, stock, transfers] = await Promise.all([
    sql<EvRow[]>`
      SELECT e.id, e.name, e.reference, e.status, e.start_at, e.end_at, e.return_due, e.prep_start,
        e.start_at < now() + interval '7 days' AS starts_soon, coalesce(e.return_due, e.end_at) < now() AS overdue,
        count(a.id) AS lines,
        count(a.id) FILTER (WHERE a.status <> 'released' AND a.qty_picked < a.quantity) AS to_pick,
        count(a.id) FILTER (WHERE a.qty_picked > a.qty_dispatched) AS picked_unsent,
        count(a.id) FILTER (WHERE a.qty_dispatched > a.qty_returned + a.qty_consumed + a.qty_missing) AS out
      FROM events e LEFT JOIN (
        SELECT id, event_id, status::text AS status, quantity, qty_picked, qty_dispatched, qty_returned, qty_consumed, qty_missing FROM allocations
        UNION ALL SELECT id, event_id, status, quantity, qty_picked, qty_dispatched, qty_returned, qty_consumed, qty_missing FROM event_extra_progress
      ) a ON a.event_id = e.id AND (a.status <> 'released' OR a.qty_picked > 0)
      WHERE e.organisation_id = ${org} AND e.status NOT IN ('draft', 'closed', 'cancelled')
      GROUP BY e.id ORDER BY e.start_at`,
    // Stock that is in the store but not where it belongs: awaiting put-away, quarantined, or stored away from home.
    sql<(StockRow & { state: string })[]>`
      SELECT b.state::text AS state, p.id AS product_id, p.name, p.code, p.unit, NULL AS asset_code, b.quantity AS qty,
        location_breadcrumb(b.home_location_id) AS home, location_breadcrumb(b.current_location_id) AS here,
        b.custody_event_id AS event_id, ev.name AS event_name
      FROM stock_balances b JOIN products p ON p.id = b.product_id LEFT JOIN events ev ON ev.id = b.custody_event_id
      WHERE b.organisation_id = ${org} AND b.quantity > 0
        AND (b.state IN ('awaiting_putaway', 'quarantined') OR (b.state = 'stored' AND b.current_location_id <> b.home_location_id))
      UNION ALL
      SELECT x.state::text, p.id, p.name, p.code, p.unit, x.asset_code, 1,
        location_breadcrumb(x.home_location_id), location_breadcrumb(x.current_location_id), x.custody_event_id, ev.name
      FROM assets x JOIN products p ON p.id = x.product_id LEFT JOIN events ev ON ev.id = x.custody_event_id
      WHERE x.organisation_id = ${org} AND x.retired_at IS NULL
        AND (x.state IN ('awaiting_putaway', 'quarantined') OR (x.state = 'stored' AND x.current_location_id <> x.home_location_id))
      ORDER BY 2, 5 NULLS FIRST`,
    sql<{ status: string; n: number }[]>`SELECT status::text, count(*)::int AS n FROM transfers
      WHERE organisation_id = ${org} AND status IN ('planned', 'in_transit', 'received') GROUP BY 1`,
  ]);

  const toPick = events.filter((e) => n(e.to_pick) > 0 && e.starts_soon);
  const toSend = events.filter((e) => n(e.picked_unsent) > 0);
  const out = events.filter((e) => n(e.out) > 0).sort((a, b) => due(a) - due(b));
  const awaiting = stock.filter((s) => s.state === "awaiting_putaway");
  const quarantined = stock.filter((s) => s.state === "quarantined");
  const away = stock.filter((s) => s.state === "stored");

  return (
    <>
      <PageHeader title="Pick &amp; return" subtitle="What needs doing in the store. Open an event to pick, dispatch, return or put away." />
      <div className="grid gap-5 lg:grid-cols-2">
        <Section title="To pick (next 7 days)" count={toPick.length}>
          <EventTable rows={toPick} tab="pick" what={(e) => <>{n(e.to_pick)} of {n(e.lines)} lines to pick</>} when={(e) => `Starts ${fmtDateTime(e.start_at)}`} />
        </Section>
        <Section title="Ready to dispatch" count={toSend.length}>
          <EventTable rows={toSend} tab="pick" what={(e) => <>{n(e.picked_unsent)} picked lines not sent</>} when={(e) => `Starts ${fmtDateTime(e.start_at)}`} />
        </Section>
        <Section title="Out at events" count={out.length}>
          <EventTable rows={out} tab="returns" what={(e) => <>{n(e.out)} lines still out{e.overdue && <> <Badge tone="bad">Overdue</Badge></>}</>}
            when={(e) => `Due back ${fmtDateTime(e.return_due ?? e.end_at)}`} />
        </Section>
        <Section id="put-away" title="Awaiting put-away" count={awaiting.length}>
          <StockTable rows={awaiting} where="Now at" />
        </Section>
        <Section title="Quarantined (damaged, faulty or incomplete)" count={quarantined.length}>
          <StockTable rows={quarantined} where="Now at" />
        </Section>
        <Panel title="Transfers">
          <p className="text-sm">{["planned", "in_transit", "received"].map((st) => `${transfers.find((t) => t.status === st)?.n ?? 0} ${{ planned: "planned", in_transit: "in transit", received: "awaiting put-away" }[st]}`).join(" · ")}
            {" "}<Link href="/transfers" className="underline">Open transfers</Link></p>
        </Panel>
        <Section title="Stored away from home" count={away.length}>
          <StockTable rows={away} where="Now at" />
        </Section>
      </div>
    </>
  );
}

function due(e: EvRow) { return new Date(e.return_due ?? e.end_at).getTime(); }

function Section({ id, title, count, children }: { id?: string; title: string; count: number; children: ReactNode }) {
  return <Panel id={id} title={`${title} (${count})`}>{count ? <div className="overflow-x-auto -m-4">{children}</div> : <Empty>Nothing here.</Empty>}</Panel>;
}

function EventTable({ rows, tab, what, when }: { rows: EvRow[]; tab: string; what: (e: EvRow) => ReactNode; when: (e: EvRow) => string }) {
  return (
    <table className="tbl">
      <thead><tr><th>Event</th><th>When</th><th>To do</th></tr></thead>
      <tbody>{rows.map((e) => (
        <tr key={e.id}>
          <td><Link href={`/events/${e.id}?tab=${tab}`} className="font-medium underline">{e.name}</Link>
            <div className="text-xs text-muted">{e.reference} · <Badge tone={EVENT_STATUS[e.status].tone}>{EVENT_STATUS[e.status].label}</Badge></div></td>
          <td className="text-sm whitespace-nowrap">{when(e)}</td>
          <td className="text-sm">{what(e)}</td>
        </tr>
      ))}</tbody>
    </table>
  );
}

function StockTable({ rows, where }: { rows: StockRow[]; where: string }) {
  return (
    <table className="tbl">
      <thead><tr><th>Item</th><th className="num">Qty</th><th>{where}</th><th>Home</th></tr></thead>
      <tbody>{rows.map((s, i) => (
        <tr key={i}>
          <td><Link href={`/inventory/${s.product_id}`} className="font-medium underline">{s.name}</Link>
            <div className="text-xs text-muted">{s.asset_code ? <span className="font-mono">{s.asset_code}</span> : s.code}
              {s.event_id && <> · from <Link href={`/events/${s.event_id}?tab=returns`} className="underline">{s.event_name}</Link></>}</div></td>
          <td className="num">{fmtQty(n(s.qty), s.unit)}</td>
          <td className="text-sm">{s.here}</td>
          <td className="text-sm">{s.home}</td>
        </tr>
      ))}</tbody>
    </table>
  );
}
