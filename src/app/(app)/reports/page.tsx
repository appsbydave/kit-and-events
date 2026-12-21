import Link from "next/link";
import { PageHeader, Panel } from "@/components/ui";
import { pageUser } from "@/server/auth/page";
import { REPORTS, type ReportKind } from "@/server/services/reports";

export const metadata = { title: "Reports" };

export default async function ReportsPage() {
  await pageUser("reports.view");
  const groups = new Map<string, ReportKind[]>();
  for (const k of Object.keys(REPORTS) as ReportKind[]) groups.set(REPORTS[k].group, [...(groups.get(REPORTS[k].group) ?? []), k]);
  return (
    <>
      <PageHeader title="Reports" subtitle="Live figures from the stock records. Every report can be printed on A4 or downloaded as CSV." />
      <div className="grid gap-5 lg:grid-cols-2">
        {[...groups.entries()].map(([group, kinds]) => (
          <Panel key={group} title={group}>
            <ul className="divide-y divide-line">
              {kinds.map((k) => (
                <li key={k} className="py-2">
                  <Link href={`/reports/${k}`} className="font-medium underline">{REPORTS[k].title}</Link>
                  <p className="text-sm text-muted">{REPORTS[k].description}</p>
                </li>
              ))}
            </ul>
          </Panel>
        ))}
      </div>
    </>
  );
}
