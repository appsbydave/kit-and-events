import Link from "next/link";
import { PageHeader, Panel } from "@/components/ui";
import { pageUser } from "@/server/auth/page";
import { can } from "@/server/auth/session";
import { sql } from "@/server/db";
import { ISSUE_KINDS, KIND_LABELS } from "@/server/services/issues";
import { IssueList, ISSUE_LIST_SQL_COLUMNS, ISSUE_LIST_SQL_FROM, type IssueListRow } from "./IssueList";

export const metadata = { title: "Issues & Maintenance" };

const VIEWS = [["open", "Open"], ["mine", "Assigned to me"], ["closed", "Closed"], ["all", "All"]] as const;

export default async function IssuesPage({ searchParams }: PageProps<"/issues">) {
  const user = await pageUser("catalogue.view");
  const sp = await searchParams;
  const view = (VIEWS.find(([v]) => v === sp.view)?.[0] ?? "open") as (typeof VIEWS)[number][0];
  const kind = typeof sp.kind === "string" && (ISSUE_KINDS as readonly string[]).includes(sp.kind) ? sp.kind : null;
  const status = view === "closed" ? ["resolved", "written_off"] : view === "all" ? ["open", "in_repair", "awaiting_parts", "resolved", "written_off"] : ["open", "in_repair", "awaiting_parts"];
  const rows = await sql<IssueListRow[]>`
    SELECT ${sql.unsafe(ISSUE_LIST_SQL_COLUMNS)} FROM ${sql.unsafe(ISSUE_LIST_SQL_FROM)}
    WHERE i.organisation_id = ${user.organisationId} AND i.status::text = ANY(${status})
      ${view === "mine" ? sql`AND i.assigned_to = ${user.id}` : sql``}
      ${kind ? sql`AND i.kind::text = ${kind}` : sql``}
    ORDER BY (i.severity = 'unsafe') DESC, (i.severity = 'high') DESC, i.reported_at DESC LIMIT 300`;
  const href = (v: string, k: string | null) => `/issues?view=${v}${k ? `&kind=${k}` : ""}`;
  return (
    <>
      <PageHeader title="Issues & Maintenance"
        subtitle="Damaged, faulty, missing or unsafe equipment. Anything taken out of service can't be reserved or dispatched until it's resolved." />
      {can(user, "issues.report") && (
        <p className="mb-4 rounded-xl border border-line bg-panel px-4 py-3 text-sm">
          <strong>Report a problem:</strong> <Link href="/scan" className="underline">scan the item</Link> or <Link href="/inventory" className="underline">find it in Inventory</Link>, open it, then use its report form.
          While picking for an event, tap the item&rsquo;s name on the pick list, then &ldquo;Report a problem&rdquo;.
        </p>
      )}
      <nav aria-label="Issue views" className="flex flex-wrap gap-2 mb-3">
        {VIEWS.map(([v, label]) => <Link key={v} href={href(v, kind)} className={`btn ${v === view ? "btn-primary" : "btn-secondary"} !min-h-8 !py-1 text-sm`}>{label}</Link>)}
        <span className="mx-2 border-l border-line" />
        <Link href={href(view, null)} className={`btn ${!kind ? "btn-primary" : "btn-secondary"} !min-h-8 !py-1 text-sm`}>Any problem</Link>
        {ISSUE_KINDS.map((k) => <Link key={k} href={href(view, k)} className={`btn ${k === kind ? "btn-primary" : "btn-secondary"} !min-h-8 !py-1 text-sm`}>{KIND_LABELS[k]}</Link>)}
      </nav>
      <Panel>
        <IssueList rows={rows} empty={view === "open" ? "No open issues." : "Nothing here."} />
      </Panel>
    </>
  );
}
