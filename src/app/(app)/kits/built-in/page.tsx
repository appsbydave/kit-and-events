import Link from "next/link";
import { Empty, PageHeader, Panel } from "@/components/ui";
import { fmtQty } from "@/lib/format";
import { pageUser } from "@/server/auth/page";
import { can } from "@/server/auth/session";
import { sql } from "@/server/db";
import { siteStock } from "@/server/services/built-in";
import { BuiltInTicks, type TickPlace } from "./BuiltInTicks";

export const metadata = { title: "Built-in kit" };

export default async function BuiltInKitPage({ searchParams }: PageProps<"/kits/built-in">) {
  const user = await pageUser("catalogue.view");
  const sp = await searchParams;
  const sites = await sql<{ id: string; name: string }[]>`
    SELECT id, name FROM locations WHERE organisation_id = ${user.organisationId} AND type = 'site' AND NOT is_archived ORDER BY sort_order, name`;
  const site = sites.find((s) => s.id === sp.site) ?? sites[0];
  const stock = site ? await siteStock(sql, user, site.id) : [];
  const manage = can(user, "kits.manage", site?.id ?? null);

  const places: TickPlace[] = [];
  for (const s of stock) {
    let p = places.find((x) => x.id === s.locationId);
    // The venue is already chosen above, so leave its name off each place.
    if (!p) places.push((p = { id: s.locationId, name: s.place.split(" → ").slice(1).join(" → ") || s.place, items: [] }));
    p.items.push({ value: `${s.productId}:${s.locationId}`, label: s.productName, quantity: fmtQty(s.quantity, s.unit), builtIn: s.builtIn });
  }
  const marked = places.map((p) => ({ ...p, items: p.items.filter((i) => i.builtIn) })).filter((p) => p.items.length);

  return (
    <>
      <PageHeader
        title="Built-in kit"
        subtitle="Tick what is installed at each venue. It's then included on every event held there, with nothing to reserve, pick or bring back, and it's never offered to events somewhere else."
        actions={<Link href="/kits" className="btn btn-secondary">Kits & Templates</Link>}
      />
      <nav aria-label="Venues" className="flex gap-1 overflow-x-auto border-b border-line mb-4">
        {sites.map((s) => (
          <Link key={s.id} href={`/kits/built-in?site=${s.id}`} aria-current={s.id === site.id ? "page" : undefined}
            className={`px-3 py-2 text-sm whitespace-nowrap border-b-2 ${s.id === site.id ? "border-brand font-semibold" : "border-transparent text-muted hover:text-ink"}`}>{s.name}</Link>
        ))}
      </nav>
      {!stock.length ? <Panel><Empty>No equipment is kept here yet.</Empty></Panel>
        : manage ? <BuiltInTicks key={site.id} siteId={site.id} places={places} />
        : marked.length ? marked.map((p) => (
          <Panel key={p.id} title={p.name} className="mb-4"><ul className="text-sm space-y-1">{p.items.map((i) => <li key={i.value}>{i.label} <span className="text-muted">{i.quantity}</span></li>)}</ul></Panel>
        )) : <Panel><Empty>Nothing is marked as built in here.</Empty></Panel>}
    </>
  );
}
