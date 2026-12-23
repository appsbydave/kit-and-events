import { randomUUID } from "node:crypto";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ActionForm, Field } from "@/components/ActionForm";
import { Badge, Empty, PageHeader, Panel, STATE_LABEL } from "@/components/ui";
import { fmtDate, fmtDateTime, fmtQty } from "@/lib/format";
import { pageUser } from "@/server/auth/page";
import { can } from "@/server/auth/session";
import { sql } from "@/server/db";
import { listLocations } from "@/server/services/locations";
import { KIND_LABELS, OPEN_STATUSES, RESOLUTION_LABELS, SEVERITIES, STATUS_LABELS, type IssueKind, type Resolution } from "@/server/services/issues";
import { moveIssueStockAction, resolveIssueAction, updateIssueAction } from "../actions";
import { STATUS_TONE } from "../IssueList";

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- raw SQL row; fields documented in db/migrations/0006
type Row = Record<string, any>;

export default async function IssuePage({ params }: PageProps<"/issues/[id]">) {
  const user = await pageUser("catalogue.view");
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/.test(id)) notFound();
  const [i] = await sql<Row[]>`
    SELECT i.*, (SELECT site_id FROM locations WHERE id = coalesce(i.stock_location_id, i.home_location_id)) AS site_id, p.name AS product_name, p.unit, x.asset_code, e.name AS event_name, e.reference AS event_reference,
      a.qty_dispatched AS allocation_dispatched,
      location_breadcrumb(i.stock_location_id) AS stock_crumb, location_breadcrumb(i.home_location_id) AS home_crumb,
      r.display_name AS reporter, u.display_name AS assignee, rb.display_name AS resolver
    FROM issues i JOIN products p ON p.id = i.product_id LEFT JOIN assets x ON x.id = i.asset_id LEFT JOIN events e ON e.id = i.event_id
    LEFT JOIN allocations a ON a.id = i.allocation_id
    JOIN users r ON r.id = i.reported_by LEFT JOIN users u ON u.id = i.assigned_to LEFT JOIN users rb ON rb.id = i.resolved_by
    WHERE i.id = ${id} AND i.organisation_id = ${user.organisationId}`;
  if (!i) notFound();
  const [history, movements, users, locations] = await Promise.all([
    sql<Row[]>`SELECT l.occurred_at AS created_at, l.summary, u.display_name FROM audit_log l LEFT JOIN users u ON u.id = l.user_id
               WHERE l.entity_type = 'issue' AND l.entity_id = ${id} ORDER BY l.occurred_at, l.id`,
    sql<Row[]>`SELECT m.movement_type, m.quantity, m.occurred_at, m.from_state, m.to_state, u.display_name,
                 location_breadcrumb(m.from_location_id) AS from_crumb, location_breadcrumb(m.to_location_id) AS to_crumb
               FROM inventory_movements m JOIN users u ON u.id = m.user_id WHERE m.issue_id = ${id} ORDER BY m.occurred_at, m.created_at`,
    sql<{ id: string; display_name: string }[]>`SELECT id, display_name FROM users WHERE organisation_id = ${user.organisationId} AND is_active
               AND email NOT LIKE '%@system.invalid' ORDER BY display_name`,
    listLocations(user),
  ]);
  const open = (OPEN_STATUSES as readonly string[]).includes(i.status);
  const manage = open && can(user, "issues.manage", i.site_id);
  const writeOff = open && can(user, "stock.adjust", i.site_id);
  const atEvent = i.held_state === "missing" && i.allocation_id && Number(i.allocation_dispatched) > 0;
  const outcomes: Resolution[] = i.held_state === "missing" ? (atEvent ? ["written_off"] : ["found", "written_off"])
    : i.held_state === "quarantined" ? ["repaired", "no_fault", "written_off"] : ["repaired", "no_fault"];
  const allowed = outcomes.filter((o) => (o === "written_off" ? writeOff : manage));
  const storeLocations = locations.filter((l) => l.type !== "site");
  const what = i.asset_code ? <span className="font-mono">{i.asset_code}</span> : fmtQty(i.quantity, i.unit);

  return (
    <>
      <PageHeader title={`${i.reference}: ${KIND_LABELS[i.kind as IssueKind]} ${i.product_name}`}
        subtitle={<>Reported {fmtDateTime(i.reported_at)} by {i.reporter}{i.event_name && <> · Event <Link href={`/events/${i.event_id}?tab=issues`} className="underline">{i.event_name}</Link></>}</>}
        actions={<Badge tone={STATUS_TONE[i.status]}>{STATUS_LABELS[i.status]}</Badge>} />
      <div className="grid gap-5 lg:grid-cols-[3fr_2fr]">
        <div className="grid gap-5 content-start">
          <Panel title="Details">
            <dl className="grid grid-cols-[10rem_1fr] gap-x-3 gap-y-1.5 text-sm">
              <dt className="text-muted">Equipment</dt><dd><Link href={`/inventory/${i.product_id}`} className="underline">{i.product_name}</Link> · {what}</dd>
              <dt className="text-muted">Problem</dt><dd>{KIND_LABELS[i.kind as IssueKind]}, severity {i.severity}</dd>
              <dt className="text-muted">Description</dt><dd className="whitespace-pre-wrap">{i.description}</dd>
              <dt className="text-muted">Out of service</dt>
              <dd>{!i.held_state ? "No (note only)"
                : !open ? (i.status === "written_off" ? "Written off" : "Back in service")
                : i.held_state === "quarantined" ? <>Yes: quarantined at <strong>{i.stock_crumb}</strong></>
                : atEvent ? "Missing (went missing at the event)" : "Missing"}</dd>
              <dt className="text-muted">Home location</dt><dd>{i.home_crumb}</dd>
              <dt className="text-muted">Assigned to</dt><dd>{i.assignee ?? "Nobody yet"}</dd>
              <dt className="text-muted">Expected completion</dt><dd>{i.expected_completion ? fmtDate(i.expected_completion) : "—"}</dd>
              {i.resolved_at && <><dt className="text-muted">Closed</dt><dd>{fmtDateTime(i.resolved_at)} by {i.resolver}: {i.resolution_notes}</dd></>}
            </dl>
          </Panel>
          <Panel title="History">
            {history.length || movements.length ? (
              <ul className="text-sm grid gap-1.5">
                {[...history.map((h) => ({ t: h.created_at, text: h.summary, by: h.display_name })),
                  ...movements.map((m) => ({ t: m.occurred_at, by: m.display_name,
                    text: `Stock: ${fmtQty(m.quantity)} ${STATE_LABEL[m.from_state]?.label.toLowerCase() ?? ""} → ${m.to_state ? STATE_LABEL[m.to_state]?.label.toLowerCase() : "written off"}${m.to_crumb ? ` at ${m.to_crumb}` : ""}` }))]
                  .sort((a, b) => new Date(a.t).getTime() - new Date(b.t).getTime())
                  .map((h, k) => <li key={k}><span className="text-muted">{fmtDateTime(h.t)}</span> · {h.text} <span className="text-muted">({h.by})</span></li>)}
              </ul>
            ) : <Empty>No history.</Empty>}
          </Panel>
        </div>
        <div className="grid gap-5 content-start no-print">
          {manage && (
            <Panel title="Update">
              <ActionForm keepValues action={updateIssueAction} submitLabel="Save" className="grid gap-3">
                <input type="hidden" name="issueId" value={i.id} /><input type="hidden" name="version" value={i.version} />
                <input type="hidden" name="productId" value={i.product_id} />{i.event_id && <input type="hidden" name="eventId" value={i.event_id} />}
                <div className="grid grid-cols-2 gap-3">
                  <Field label="Status" name="status"><select id="status" name="status" defaultValue={i.status} className="input">
                    {OPEN_STATUSES.map((s) => <option key={s} value={s}>{STATUS_LABELS[s]}</option>)}</select></Field>
                  <Field label="Severity" name="severity"><select id="severity" name="severity" defaultValue={i.severity} className="input">
                    {SEVERITIES.map((s) => <option key={s} value={s}>{s[0].toUpperCase() + s.slice(1)}</option>)}</select></Field>
                </div>
                <Field label="Assigned to" name="assignedTo"><select id="assignedTo" name="assignedTo" defaultValue={i.assigned_to ?? ""} className="input">
                  <option value="">Nobody</option>{users.map((u) => <option key={u.id} value={u.id}>{u.display_name}</option>)}</select></Field>
                <Field label="Expected completion" name="expectedCompletion">
                  <input id="expectedCompletion" name="expectedCompletion" type="date" defaultValue={i.expected_completion ? new Date(i.expected_completion).toISOString().slice(0, 10) : ""} className="input" /></Field>
                <Field label="Progress note (optional)" name="note"><input key={i.version} id="note" name="note" className="input" /></Field>
              </ActionForm>
            </Panel>
          )}
          {manage && i.held_state === "quarantined" && (
            <Panel title="Move for repair">
              <p className="text-sm text-muted mb-2">Records where it is being repaired. It stays out of service.</p>
              <ActionForm action={moveIssueStockAction} submitLabel="Record move" inline>
                <input type="hidden" name="issueId" value={i.id} /><input type="hidden" name="idem" value={randomUUID()} />
                <input type="hidden" name="productId" value={i.product_id} />
                <select name="toLocationId" aria-label="Move to" defaultValue={i.stock_location_id} className="input !w-auto max-w-64">
                  {storeLocations.map((l) => <option key={l.id} value={l.id}>{l.crumb}</option>)}</select>
              </ActionForm>
            </Panel>
          )}
          {allowed.length > 0 && (
            <Panel title="Close the issue">
              {atEvent && <p className="text-sm text-muted mb-2">If it turns up, use <Link href={`/events/${i.event_id}?tab=returns`} className="underline">Found on the event&apos;s Returns tab</Link>. That closes this issue.</p>}
              <ActionForm action={resolveIssueAction} submitLabel="Close issue" className="grid gap-3">
                <input type="hidden" name="issueId" value={i.id} /><input type="hidden" name="idem" value={randomUUID()} />
                <input type="hidden" name="productId" value={i.product_id} />{i.event_id && <input type="hidden" name="eventId" value={i.event_id} />}
                <Field label="Outcome" name="outcome"><select id="outcome" name="outcome" className="input">
                  {allowed.map((o) => <option key={o} value={o}>{RESOLUTION_LABELS[o]}</option>)}</select></Field>
                {i.held_state && !(allowed.length === 1 && allowed[0] === "written_off") && (
                  <Field label="Put it back at" name="toLocationId" hint="Ignored when writing off.">
                    <select id="toLocationId" name="toLocationId" defaultValue={i.home_location_id} className="input">
                      {storeLocations.map((l) => <option key={l.id} value={l.id}>{l.crumb}{l.id === i.home_location_id ? " (home)" : ""}</option>)}</select></Field>
                )}
                <Field label="What was done (required)" name="notes"><textarea id="notes" name="notes" rows={2} required className="input" /></Field>
              </ActionForm>
            </Panel>
          )}
          {open && !manage && !writeOff && <Panel><p className="text-sm text-muted">A kit coordinator or administrator works on issues.</p></Panel>}
        </div>
      </div>
    </>
  );
}
