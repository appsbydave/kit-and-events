import Link from "next/link";
import { ActionForm, Field } from "@/components/ActionForm";
import { Badge, Empty, PageHeader, Panel } from "@/components/ui";
import { fmtDate } from "@/lib/format";
import { pageUser } from "@/server/auth/page";
import { can } from "@/server/auth/session";
import { sql } from "@/server/db";
import { createKitAction, createTemplateAction } from "./actions";

export const metadata = { title: "Kits & Templates" };

export default async function KitsPage({ searchParams }: PageProps<"/kits">) {
  const user = await pageUser("catalogue.view");
  const sp = await searchParams;
  const showArchived = sp.archived === "1";
  const manage = can(user, "kits.manage");
  const [kits, templates] = await Promise.all([
    sql`SELECT k.id, k.name, k.code, k.description, k.is_standard, k.is_archived, k.is_demo, k.updated_at,
          (SELECT count(*)::int FROM kit_components kc WHERE kc.kit_id = k.id) AS lines,
          (SELECT count(*)::int FROM kit_components kc WHERE kc.child_kit_id = k.id) AS used_in
        FROM kits k WHERE k.organisation_id = ${user.organisationId} AND (${showArchived} OR NOT k.is_archived)
        ORDER BY k.is_archived, k.is_standard DESC, lower(k.name)`,
    sql`SELECT t.id, t.name, t.event_type, t.is_archived, t.is_demo, t.updated_at,
          (SELECT count(*)::int FROM event_template_items i WHERE i.template_id = t.id) AS lines
        FROM event_templates t WHERE t.organisation_id = ${user.organisationId} AND (${showArchived} OR NOT t.is_archived)
        ORDER BY t.is_archived, lower(t.name)`,
  ]);
  return (
    <>
      <PageHeader
        title="Kits & Templates"
        subtitle="Kits are reusable bundles of equipment. Templates are starting kit lists for regular kinds of event. Adding either to an event copies it, so later edits here never change existing events."
        actions={<><Link href="/kits/built-in" className="btn btn-secondary">Built-in kit</Link><Link href={showArchived ? "/kits" : "/kits?archived=1"} className="btn btn-secondary">{showArchived ? "Hide archived" : "Show archived"}</Link></>}
      />
      <div className="grid gap-5 lg:grid-cols-2">
        <Panel title={`Kits (${kits.length})`}>
          {kits.length ? (
            <div className="overflow-x-auto -m-4"><table className="tbl">
              <thead><tr><th>Kit</th><th className="num">Lines</th><th>Updated</th></tr></thead>
              <tbody>{kits.map((k) => (
                <tr key={k.id}>
                  <td><Link href={`/kits/${k.id}`} className="font-medium hover:underline">{k.name}</Link>
                    {k.code && <span className="text-xs text-muted"> · {k.code}</span>}{" "}
                    {k.is_standard && <Badge tone="ok">Standard</Badge>} {k.is_archived && <Badge tone="off">Archived</Badge>} {k.is_demo && <Badge tone="info">Demo</Badge>}
                    {k.used_in > 0 && <div className="text-xs text-muted">Inside {k.used_in} other kit{k.used_in > 1 ? "s" : ""}</div>}
                    {k.description && <div className="text-xs text-muted line-clamp-1">{k.description}</div>}</td>
                  <td className="num">{k.lines}</td><td>{fmtDate(k.updated_at)}</td>
                </tr>
              ))}</tbody>
            </table></div>
          ) : <Empty>No kits yet.{manage ? " Create one below." : ""}</Empty>}
        </Panel>
        <Panel title={`Event templates (${templates.length})`}>
          {templates.length ? (
            <div className="overflow-x-auto -m-4"><table className="tbl">
              <thead><tr><th>Template</th><th className="num">Lines</th><th>Updated</th></tr></thead>
              <tbody>{templates.map((t) => (
                <tr key={t.id}>
                  <td><Link href={`/kits/templates/${t.id}`} className="font-medium hover:underline">{t.name}</Link>
                    {t.event_type && <span className="text-xs text-muted"> · {t.event_type}</span>}{" "}
                    {t.is_archived && <Badge tone="off">Archived</Badge>} {t.is_demo && <Badge tone="info">Demo</Badge>}</td>
                  <td className="num">{t.lines}</td><td>{fmtDate(t.updated_at)}</td>
                </tr>
              ))}</tbody>
            </table></div>
          ) : <Empty>No templates yet.{manage ? " Create one below." : ""}</Empty>}
        </Panel>
        {manage && (
          <>
            <Panel title="New kit">
              <ActionForm action={createKitAction} submitLabel="Create kit" pendingLabel="Creating…" className="grid gap-2">
                <Field label="Name" name="name"><input id="name" name="name" className="input" required placeholder="e.g. Small PA System" /></Field>
                <Field label="Code (optional)" name="code"><input id="code" name="code" className="input" /></Field>
                <Field label="Description (optional)" name="description"><textarea id="description" name="description" className="input" rows={2} /></Field>
              </ActionForm>
            </Panel>
            <Panel title="New event template">
              <ActionForm action={createTemplateAction} submitLabel="Create template" pendingLabel="Creating…" className="grid gap-2">
                <Field label="Name" name="tname"><input id="tname" name="name" className="input" required placeholder="e.g. Sunday Morning Service" /></Field>
                <Field label="Event type (optional)" name="eventType"><input id="eventType" name="eventType" className="input" /></Field>
                <div className="grid grid-cols-3 gap-2">
                  <Field label="Event length (hours)" name="durationHours"><input id="durationHours" name="durationHours" type="number" min="0.25" step="0.25" className="input" /></Field>
                  <Field label="Prep before (hours)" name="prepHours"><input id="prepHours" name="prepHours" type="number" min="0" step="0.25" defaultValue={0} className="input" /></Field>
                  <Field label="Return after (hours)" name="returnHours"><input id="returnHours" name="returnHours" type="number" min="0" step="0.25" defaultValue={0} className="input" /></Field>
                </div>
              </ActionForm>
            </Panel>
          </>
        )}
      </div>
    </>
  );
}
