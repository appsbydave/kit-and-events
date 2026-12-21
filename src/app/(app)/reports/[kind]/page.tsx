import Link from "next/link";
import { notFound } from "next/navigation";
import { PrintButton } from "@/components/PrintButton";
import { Empty, PageHeader, Panel } from "@/components/ui";
import { fmtDate, fmtDateTime } from "@/lib/format";
import { pageUser } from "@/server/auth/page";
import { can } from "@/server/auth/session";
import { sql } from "@/server/db";
import { REPORTS, resolveRange, runReport, type ReportKind } from "@/server/services/reports";

export default async function ReportPage({ params, searchParams }: PageProps<"/reports/[kind]">) {
  const user = await pageUser("reports.view");
  const { kind } = await params;
  if (!(kind in REPORTS)) notFound();
  const k = kind as ReportKind;
  const sp = await searchParams;
  const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) ?? null;
  const range = resolveRange(k, { from: one(sp.from), to: one(sp.to) });
  const [report, [org]] = await Promise.all([
    runReport(user, k, range ?? {}),
    sql<{ name: string }[]>`SELECT name FROM organisations WHERE id = ${user.organisationId}`,
  ]);
  const meta = REPORTS[k];
  const qs = range ? `?from=${range.from}&to=${range.to}` : "";
  const iso = (s: string) => new Date(`${s}T12:00:00Z`);

  return (
    <article>
      <div className="no-print">
        <PageHeader title={meta.title} subtitle={meta.description}
          actions={<div className="flex flex-wrap gap-2"><PrintButton label="Print" />
            {can(user, "data.export") && <a href={`/api/report/${k}${qs}`} className="btn btn-secondary">Download CSV</a>}</div>} />
        <p className="text-sm mb-4"><Link href="/reports" className="underline">All reports</Link></p>
        {range && (
          <form className="flex flex-wrap items-end gap-3 mb-4" method="get">
            <label className="text-sm">From<input type="date" name="from" defaultValue={range.from} className="input block" /></label>
            <label className="text-sm">To<input type="date" name="to" defaultValue={range.to} className="input block" /></label>
            <button className="btn btn-secondary" type="submit">Show</button>
          </form>
        )}
      </div>
      <header className="hidden print:block mb-3">
        <h1 className="text-lg font-semibold">{org.name}: {meta.title}</h1>
        <p className="text-xs">{range && <>{fmtDate(iso(range.from))} to {fmtDate(iso(range.to))} · </>}Printed {fmtDateTime(new Date())} by {user.displayName}</p>
      </header>
      <Panel title={`${report.rows.length} row(s)`}>
        {report.note && <p className="text-sm text-muted mb-3">{report.note}</p>}
        {report.rows.length ? (
          <div className="overflow-x-auto -mx-4"><table className="tbl">
            <thead><tr>{report.columns.map((c) => <th key={c.key} className={c.num ? "num" : ""}>{c.label}</th>)}</tr></thead>
            <tbody>{report.rows.map((r, i) => (
              <tr key={i}>{report.columns.map((c, j) => (
                <td key={c.key} className={c.num ? "num" : ""}>
                  {j === 0 && r._href ? <Link href={r._href} className="underline">{r[c.key]}</Link> : r[c.key]}
                </td>
              ))}</tr>
            ))}</tbody>
          </table></div>
        ) : <Empty>Nothing to report.</Empty>}
      </Panel>
    </article>
  );
}
