import Link from "next/link";
import { Empty, PageHeader, Panel } from "@/components/ui";
import { fmtDay } from "@/lib/format";
import { pageUser } from "@/server/auth/page";
import { sql } from "@/server/db";

export const metadata = { title: "Search" };

export default async function SearchPage({ searchParams }: PageProps<"/search">) {
  const user = await pageUser();
  const sp = await searchParams;
  const q = typeof sp.q === "string" ? sp.q.trim() : "";
  const like = `%${q.toLowerCase()}%`;
  const org = user.organisationId;
  const [products, assets, locations, events, kits] = q
    ? await Promise.all([
        sql`SELECT id, name, code FROM products WHERE organisation_id = ${org} AND (lower(name) LIKE ${like} OR lower(code) LIKE ${like} OR lower(coalesce(barcode,'')) LIKE ${like}) ORDER BY name LIMIT 20`,
        sql`SELECT a.asset_code, a.serial_number, p.id AS product_id, p.name FROM assets a JOIN products p ON p.id = a.product_id
            WHERE a.organisation_id = ${org} AND (lower(a.asset_code) LIKE ${like} OR lower(coalesce(a.serial_number,'')) LIKE ${like} OR lower(coalesce(a.barcode,'')) LIKE ${like}) ORDER BY a.asset_code LIMIT 20`,
        sql`SELECT id, location_breadcrumb(id) AS crumb FROM locations WHERE organisation_id = ${org} AND (lower(name) LIKE ${like} OR lower(coalesce(code,'')) LIKE ${like}) ORDER BY location_route_key(id) LIMIT 20`,
        sql`SELECT id, reference, name, start_at FROM events WHERE organisation_id = ${org} AND (lower(name) LIKE ${like} OR lower(reference) LIKE ${like}) ORDER BY start_at DESC LIMIT 20`,
        sql`SELECT id, name FROM kits WHERE organisation_id = ${org} AND lower(name) LIKE ${like} ORDER BY name LIMIT 20`,
      ])
    : [[], [], [], [], []];
  const total = products.length + assets.length + locations.length + events.length + kits.length;
  return (
    <>
      <PageHeader title={q ? `Search: “${q}”` : "Search"} subtitle={q ? `${total} result${total === 1 ? "" : "s"}` : "Use the search box above."} />
      {q && total === 0 && <Panel><Empty>Nothing found. Try a shorter word, an asset tag or a location code.</Empty></Panel>}
      <div className="grid gap-4 lg:grid-cols-2">
        {products.length > 0 && <Panel title="Equipment"><ul className="space-y-1">{products.map((p) => <li key={p.id}><Link className="hover:underline" href={`/inventory/${p.id}`}>{p.name}</Link> <span className="text-xs font-mono text-muted">{p.code}</span></li>)}</ul></Panel>}
        {assets.length > 0 && <Panel title="Asset tags"><ul className="space-y-1">{assets.map((a) => <li key={a.asset_code}><Link className="hover:underline" href={`/inventory/${a.product_id}`}><span className="font-mono">{a.asset_code}</span> {a.name}</Link>{a.serial_number && <span className="text-xs text-muted"> · S/N {a.serial_number}</span>}</li>)}</ul></Panel>}
        {locations.length > 0 && <Panel title="Locations"><ul className="space-y-1">{locations.map((l) => <li key={l.id}><Link className="hover:underline" href={`/locations/${l.id}`}>{l.crumb}</Link></li>)}</ul></Panel>}
        {events.length > 0 && <Panel title="Events"><ul className="space-y-1">{events.map((e) => <li key={e.id}><Link className="hover:underline" href={`/events/${e.id}`}>{e.name}</Link> <span className="text-xs text-muted">{e.reference} · {fmtDay(e.start_at)}</span></li>)}</ul></Panel>}
        {kits.length > 0 && <Panel title="Kits"><ul className="space-y-1">{kits.map((k) => <li key={k.id}>{k.name}</li>)}</ul></Panel>}
      </div>
    </>
  );
}
