import { headers } from "next/headers";
import Link from "next/link";
import QRCode from "qrcode";
import { PrintButton } from "@/components/PrintButton";
import { PageHeader, Panel } from "@/components/ui";
import { pageUser } from "@/server/auth/page";
import { sql } from "@/server/db";
import { labelUrl, locationLabelCode } from "@/server/services/scan";

export const metadata = { title: "QR labels" };

interface Label { code: string; title: string; sub: string }

async function origin() {
  if (process.env.APP_URL) return process.env.APP_URL;
  const h = await headers();
  return `${h.get("x-forwarded-proto") ?? "https"}://${h.get("x-forwarded-host") ?? h.get("host")}`;
}

/** A4 sheets of QR labels (3 × 8, 70 × 37 mm). Printing changes nothing. */
export default async function LabelsPage({ searchParams }: PageProps<"/labels">) {
  const user = await pageUser("catalogue.view");
  const sp = await searchParams;
  const kind = sp.kind === "locations" ? "locations" : "assets";
  const product = typeof sp.product === "string" && /^[0-9a-f-]{36}$/.test(sp.product) ? sp.product : null;
  const under = typeof sp.under === "string" && /^[0-9a-f-]{36}$/.test(sp.under) ? sp.under : null;
  const [products, sites] = await Promise.all([
    sql<{ id: string; name: string }[]>`SELECT id, name FROM products WHERE organisation_id = ${user.organisationId} AND tracking_type = 'serialised' AND NOT is_archived ORDER BY lower(name)`,
    sql<{ id: string; crumb: string }[]>`SELECT id, location_breadcrumb(id) AS crumb FROM locations WHERE organisation_id = ${user.organisationId} AND NOT is_archived AND depth <= 1 ORDER BY location_route_key(id)`,
  ]);

  let labels: Label[] = [];
  if (kind === "assets" && product) {
    const rows = await sql<{ asset_code: string; name: string; home: string }[]>`
      SELECT x.asset_code, p.name, location_breadcrumb(x.home_location_id) AS home FROM assets x JOIN products p ON p.id = x.product_id
      WHERE x.organisation_id = ${user.organisationId} AND x.product_id = ${product} AND x.retired_at IS NULL ORDER BY x.asset_code`;
    labels = rows.map((r) => ({ code: r.asset_code, title: r.asset_code, sub: `${r.name} · Home: ${r.home}` }));
  } else if (kind === "locations" && under) {
    const rows = await sql<{ id: string; code: string | null; crumb: string; name: string }[]>`
      WITH RECURSIVE t AS (SELECT id FROM locations WHERE id = ${under} AND organisation_id = ${user.organisationId}
                           UNION ALL SELECT l.id FROM locations l JOIN t ON l.parent_id = t.id)
      SELECT l.id, l.code, l.name, location_breadcrumb(l.id) AS crumb FROM locations l JOIN t ON t.id = l.id
      WHERE NOT l.is_archived ORDER BY location_route_key(l.id)`;
    labels = rows.map((r) => ({ code: locationLabelCode(r), title: r.name, sub: r.crumb }));
  }
  const base = await origin();
  const svgs = await Promise.all(labels.map((l) => QRCode.toString(labelUrl(base, l.code), { type: "svg", margin: 0, errorCorrectionLevel: "M" })));

  return (
    <>
      <div className="no-print">
        <PageHeader title="QR labels" subtitle="Print on A4 label sheets (3 across, 8 down, 70 × 37 mm). Scanning a label opens it in this app; it still needs a signed-in user." />
        <Panel>
          <form action="/labels" className="flex flex-wrap gap-3 items-end">
            <div className="field"><label htmlFor="kind">Labels for</label>
              <select id="kind" name="kind" defaultValue={kind} className="input"><option value="assets">Asset tags</option><option value="locations">Locations (shelves, cupboards…)</option></select></div>
            <div className="field"><label htmlFor="product">Equipment (asset tags)</label>
              <select id="product" name="product" defaultValue={product ?? ""} className="input"><option value="">Choose…</option>{products.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select></div>
            <div className="field"><label htmlFor="under">Site or building (locations)</label>
              <select id="under" name="under" defaultValue={under ?? ""} className="input"><option value="">Choose…</option>{sites.map((s) => <option key={s.id} value={s.id}>{s.crumb}</option>)}</select></div>
            <button className="btn btn-primary">Show labels</button>
            {labels.length > 0 && <PrintButton label={`Print ${labels.length} labels`} />}
          </form>
          {!labels.length && <p className="text-sm text-muted mt-3">Choose what to label. <Link href="/scan" className="underline">Open the scanner</Link>.</p>}
        </Panel>
      </div>
      {labels.length > 0 && (
        <div className="labels-sheet mt-4">
          {labels.map((l, i) => (
            <div key={l.code} className="label">
              <div className="label-qr" dangerouslySetInnerHTML={{ __html: svgs[i] }} />
              <div className="min-w-0"><div className="font-semibold text-[11pt] leading-tight break-words">{l.title}</div>
                <div className="text-[7pt] leading-tight mt-0.5 break-words">{l.sub}</div><div className="text-[6pt] font-mono mt-0.5">{l.code}</div></div>
            </div>
          ))}
        </div>
      )}
    </>
  );
}
