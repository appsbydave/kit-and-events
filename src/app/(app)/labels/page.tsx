import Link from "next/link";
import QRCode from "qrcode";
import { PrintButton } from "@/components/PrintButton";
import { PrintLabelButton } from "@/components/PrintLabelButton";
import { PageHeader, Panel } from "@/components/ui";
import { pageUser } from "@/server/auth/page";
import { sql } from "@/server/db";
import { appOrigin } from "@/server/origin";
import type { LabelTarget } from "@/server/services/labels";
import { labelUrl, locationLabelCode } from "@/server/services/scan";

export const metadata = { title: "QR labels" };

interface Label { code: string; title: string; sub: string; target: LabelTarget }

/** QR labels, on the Bluetooth label printer (40 × 12 mm) or A4 sheets (3 × 8, 70 × 37 mm). Never changes stock. */
export default async function LabelsPage({ searchParams }: PageProps<"/labels">) {
  const user = await pageUser("catalogue.view");
  const sp = await searchParams;
  const kind = sp.kind === "locations" ? "locations" : sp.kind === "assets" ? "assets" : "equipment";
  const product = typeof sp.product === "string" && /^[0-9a-f-]{36}$/.test(sp.product) ? sp.product : null;
  const under = typeof sp.under === "string" && /^[0-9a-f-]{36}$/.test(sp.under) ? sp.under : null;
  const [products, sites] = await Promise.all([
    sql<{ id: string; name: string }[]>`SELECT id, name FROM products WHERE organisation_id = ${user.organisationId} AND tracking_type = 'serialised' AND NOT is_archived ORDER BY lower(name)`,
    sql<{ id: string; crumb: string }[]>`SELECT id, location_breadcrumb(id) AS crumb FROM locations WHERE organisation_id = ${user.organisationId} AND NOT is_archived AND depth <= 1 ORDER BY location_route_key(id)`,
  ]);

  let labels: Label[] = [];
  if (kind === "equipment" && under) {
    // One label per type of equipment whose home is in this place.
    const rows = await sql<{ id: string; name: string; code: string }[]>`
      SELECT p.id, p.name, p.code FROM products p WHERE p.organisation_id = ${user.organisationId} AND NOT p.is_archived AND EXISTS (
        SELECT 1 FROM locations l WHERE (l.id = ${under} OR ${under} = ANY(l.path_ids)) AND (
          EXISTS (SELECT 1 FROM stock_balances b WHERE b.product_id = p.id AND b.home_location_id = l.id AND b.quantity > 0)
          OR EXISTS (SELECT 1 FROM assets a WHERE a.product_id = p.id AND a.home_location_id = l.id AND a.retired_at IS NULL)))
      ORDER BY lower(p.name)`;
    labels = rows.map((r) => ({ code: r.code, title: r.name, sub: "", target: { kind: "product", id: r.id } }));
  } else if (kind === "assets" && product) {
    const rows = await sql<{ id: string; asset_code: string; name: string; home: string }[]>`
      SELECT x.id, x.asset_code, p.name, location_breadcrumb(x.home_location_id) AS home FROM assets x JOIN products p ON p.id = x.product_id
      WHERE x.organisation_id = ${user.organisationId} AND x.product_id = ${product} AND x.retired_at IS NULL ORDER BY x.asset_code`;
    labels = rows.map((r) => ({ code: r.asset_code, title: r.asset_code, sub: `${r.name} · Home: ${r.home}`, target: { kind: "asset", id: r.id } }));
  } else if (kind === "locations" && under) {
    const rows = await sql<{ id: string; code: string | null; crumb: string; name: string }[]>`
      WITH RECURSIVE t AS (SELECT id FROM locations WHERE id = ${under} AND organisation_id = ${user.organisationId}
                           UNION ALL SELECT l.id FROM locations l JOIN t ON l.parent_id = t.id)
      SELECT l.id, l.code, l.name, location_breadcrumb(l.id) AS crumb FROM locations l JOIN t ON t.id = l.id
      WHERE NOT l.is_archived ORDER BY location_route_key(l.id)`;
    labels = rows.map((r) => ({ code: locationLabelCode(r), title: r.name, sub: r.crumb, target: { kind: "location", id: r.id } }));
  }
  const base = await appOrigin();
  const svgs = await Promise.all(labels.map((l) => QRCode.toString(labelUrl(base, l.code), { type: "svg", margin: 0, errorCorrectionLevel: "M" })));

  return (
    <>
      <div className="no-print">
        <PageHeader title="QR labels" subtitle="Print on the label printer (40 × 12 mm) or on A4 label sheets (3 across, 8 down, 70 × 37 mm). Scanning a label opens it in this app; it still needs a signed-in user." />
        <Panel>
          <form action="/labels" className="flex flex-wrap gap-3 items-end">
            <div className="field"><label htmlFor="kind">Labels for</label>
              <select id="kind" name="kind" defaultValue={kind} className="input"><option value="equipment">Equipment (one per type)</option><option value="assets">Asset tags</option><option value="locations">Locations (shelves, cupboards…)</option></select></div>
            <div className="field"><label htmlFor="product">Equipment (asset tags)</label>
              <select id="product" name="product" defaultValue={product ?? ""} className="input"><option value="">Choose…</option>{products.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select></div>
            <div className="field"><label htmlFor="under">Site or building (equipment, locations)</label>
              <select id="under" name="under" defaultValue={under ?? ""} className="input"><option value="">Choose…</option>{sites.map((s) => <option key={s.id} value={s.id}>{s.crumb}</option>)}</select></div>
            <button className="btn btn-primary">Show labels</button>
          </form>
          {labels.length > 0 && (
            <div className="flex flex-wrap gap-3 items-start mt-3">
              <PrintLabelButton key={`${kind}-${product}-${under}`} targets={labels.map((l) => l.target)} label={`Print ${labels.length} on the label printer`} className="btn btn-primary" />
              <PrintButton label={`Print ${labels.length} on A4`} />
            </div>
          )}
          {!labels.length && <p className="text-sm text-muted mt-3">{(kind === "assets" ? product : under) ? "Nothing to label there. " : ""}Choose what to label. <Link href="/scan" className="underline">Open the scanner</Link>.</p>}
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
