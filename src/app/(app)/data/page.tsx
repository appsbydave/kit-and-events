import { PageHeader, Panel } from "@/components/ui";
import { pageUser } from "@/server/auth/page";
import { can } from "@/server/auth/session";
import { EXPORTS } from "@/server/services/exports";
import { IMPORT_FIELDS, IMPORT_KINDS, IMPORT_LABELS } from "@/server/services/imports";
import { ImportWizard } from "./ImportWizard";

export const metadata = { title: "Import & export" };

export default async function DataPage() {
  const user = await pageUser();
  const canImport = can(user, "data.import");
  const canExport = can(user, "data.export");
  return (
    <>
      <PageHeader title="Import & export" subtitle="Spreadsheets in and out (CSV). Imports are checked before anything is saved and never overwrite records unless you choose to." />
      <div className="grid gap-5">
        {canImport && (
          <Panel title="Import">
            <p className="text-sm text-muted mb-3">Import in this order: locations, then equipment, then assets and stock. Stock and assets are recorded as opening balances with full history.</p>
            <ImportWizard kinds={IMPORT_KINDS.map((k) => ({ kind: k, label: IMPORT_LABELS[k] }))}
              fields={Object.fromEntries(IMPORT_KINDS.map((k) => [k, IMPORT_FIELDS[k].map(({ key, label, required, hint }) => ({ key, label, required, hint }))])) as never} />
          </Panel>
        )}
        {canExport && (
          <Panel title="Export">
            <ul className="grid gap-1.5 sm:grid-cols-2 text-sm">
              {Object.entries(EXPORTS).map(([k, label]) => <li key={k}><a className="underline" href={`/api/export/${k}`} download>{label}</a> <span className="text-muted">(CSV)</span></li>)}
            </ul>
            <p className="text-xs text-muted mt-3">Opens in Excel. Dates are DD/MM/YYYY, 24-hour, UK time.</p>
          </Panel>
        )}
        {!canImport && !canExport && <Panel><p className="text-sm">You don&apos;t have permission to import or export data.</p></Panel>}
      </div>
    </>
  );
}
