import Link from "next/link";
import { ActionForm, Field } from "@/components/ActionForm";
import { FilterBar } from "@/components/FilterBar";
import { Badge, Empty, LinkButton, ListRow, PageHeader, Panel, PlaceName } from "@/components/ui";
import { fmtQty } from "@/lib/format";
import { pageUser } from "@/server/auth/page";
import { can } from "@/server/auth/session";
import { sql } from "@/server/db";
import { inventoryList, listCategories, type InventoryRow } from "@/server/services/catalogue";
import { createCategoryAction } from "./actions";

export const metadata = { title: "Inventory" };

const TRACK: Record<string, string> = { serialised: "Individual", bulk: "Quantity", consumable: "Consumable" };
const s = (v: unknown) => (typeof v === "string" && v ? v : undefined);

export default async function InventoryPage({ searchParams }: PageProps<"/inventory">) {
  const user = await pageUser("catalogue.view");
  const sp = await searchParams;
  const f = { q: s(sp.q), categoryId: s(sp.category), siteId: s(sp.site), tracking: s(sp.tracking), status: s(sp.status), archived: sp.archived === "1" };
  const [rows, cats, sites] = await Promise.all([
    inventoryList(user, f),
    listCategories(user),
    sql<{ id: string; name: string }[]>`SELECT id, name FROM locations WHERE organisation_id = ${user.organisationId} AND type = 'site' AND NOT is_archived ORDER BY sort_order, name`,
  ]);
  const byPlace = new Map<string, { route: string; items: InventoryRow[] }>();
  for (const r of rows) {
    const crumb = r.place ?? "No home yet";
    const g = byPlace.get(crumb) ?? { route: r.place_route ?? "", items: [] };
    g.items.push(r);
    byPlace.set(crumb, g);
  }
  const places = [...byPlace].sort(([, a], [, b]) => Number(!a.route) - Number(!b.route) || a.route.localeCompare(b.route)).map(([crumb, g]) => [crumb, g.items] as const);
  const none = <Empty>No equipment matches. {can(user, "catalogue.manage") && <Link className="underline" href="/inventory/new">Add equipment</Link>}</Empty>;
  return (
    <>
      <PageHeader
        title="Inventory"
        subtitle={`${rows.length} kind${rows.length === 1 ? "" : "s"} of equipment${rows.length === 500 ? " (first 500, refine your search)" : ""}`}
        actions={can(user, "catalogue.manage") ? <LinkButton href="/inventory/new" variant="primary">New equipment</LinkButton> : null}
      />
      <FilterBar placeholder="Name, label or code" values={{ q: f.q, site: f.siteId, category: f.categoryId, status: f.status, tracking: f.tracking }} chips={[
        { name: "site", label: "Site", any: "All sites", options: sites.map((x) => ({ value: x.id, label: x.name })) },
        { name: "category", label: "Category", any: "All categories", options: cats.map((c) => ({ value: c.id, label: c.label })) },
        { name: "status", label: "Status", any: "Any status", options: [
          { value: "out", label: "Some out at events" }, { value: "awaiting", label: "Waiting to be put away" }, { value: "misplaced", label: "Not in home location" },
          { value: "unavailable", label: "Damaged or missing" }, { value: "low", label: "Below minimum stock" }] },
        { name: "tracking", label: "Type", any: "All types", options: Object.entries(TRACK).map(([value, label]) => ({ value, label })) },
      ]} />
      {/* On a phone: one list per place, in walking order. */}
      <div className="grid gap-5 md:hidden">
        {places.map(([crumb, items]) => (
          <section key={crumb}>
            <h2 className="mb-2 font-medium"><PlaceName crumb={crumb} /></h2>
            <ul className="list-card">{items.map((r) => <PhoneRow key={r.id} r={r} />)}</ul>
          </section>
        ))}
        {!rows.length && <Panel>{none}</Panel>}
      </div>
      <div className="hidden md:block">
      <Panel>
        {rows.length ? (
          <div className="overflow-x-auto -m-4">
            <table className="tbl">
              <thead><tr><th>Equipment</th><th>Code</th><th>Category</th><th>Type</th><th className="num">Owned</th><th className="num">In store</th><th className="num">Out</th><th className="num">Awaiting</th><th className="num">Unavailable</th><th>Sites</th></tr></thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.id}>
                    <td><Link href={`/inventory/${r.id}`} className="font-medium hover:underline">{r.name}</Link>
                      <div className="space-x-1 mt-0.5">
                        {Number(r.misplaced) > 0 && <Badge tone="warn">{fmtQty(r.misplaced)} misplaced</Badge>}
                        {r.min_stock !== null && Number(r.in_store) < Number(r.min_stock) && <Badge tone="warn">Low stock</Badge>}
                      </div></td>
                    <td className="font-mono text-xs">{r.code}</td>
                    <td>{r.category ?? "—"}</td>
                    <td>{TRACK[r.tracking_type]}</td>
                    <td className="num">{fmtQty(r.owned, r.unit)}</td>
                    <td className="num">{fmtQty(r.in_store)}</td>
                    <td className="num">{Number(r.out) ? fmtQty(r.out) : "—"}</td>
                    <td className="num">{Number(r.awaiting) ? fmtQty(r.awaiting) : "—"}</td>
                    <td className="num">{Number(r.unavailable) ? <span className="text-bad font-semibold">{fmtQty(r.unavailable)}</span> : "—"}</td>
                    <td>{r.sites ?? "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : none}
      </Panel>
      </div>
      {can(user, "catalogue.manage") && (
        <Panel title="Add category" className="mt-5 no-print">
          <ActionForm action={createCategoryAction} submitLabel="Add category" resetOnSuccess className="grid gap-3 sm:grid-cols-2">
            <Field label="Name" name="name"><input id="name" name="name" required className="input" /></Field>
            <Field label="Inside category (optional)" name="parentId">
              <select id="parentId" name="parentId" className="input"><option value="">— Top level —</option>{cats.filter((c) => !c.parent_id).map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select>
            </Field>
          </ActionForm>
        </Panel>
      )}
    </>
  );
}

/** The number people want is how many they can take now; anything else worth knowing goes underneath. */
function PhoneRow({ r }: { r: InventoryRow }) {
  const n = (v: number | string | null) => Number(v);
  const others = r.places - 1;
  return (
    <ListRow href={`/inventory/${r.id}`} icon="box" title={r.name}
      detail={<>{r.category ?? TRACK[r.tracking_type]}{others > 0 && `, +${others} other place${others === 1 ? "" : "s"}`}</>}
      aside={<>
        <span><strong className="block text-lg font-medium leading-tight text-ink">{fmtQty(r.in_store)}</strong> {r.unit !== "each" && `${r.unit}, `}in store</span>
        {n(r.out) > 0 && <span>{fmtQty(r.out)} out</span>}
        {n(r.awaiting) > 0 && <Badge tone="warn">{fmtQty(r.awaiting)} to put away</Badge>}
        {n(r.unavailable) > 0 && <Badge tone="bad">{fmtQty(r.unavailable)} damaged or missing</Badge>}
        {n(r.misplaced) > 0 && <Badge tone="warn">{fmtQty(r.misplaced)} misplaced</Badge>}
        {r.min_stock !== null && n(r.in_store) < n(r.min_stock) && <Badge tone="warn">Low stock</Badge>}
      </>} />
  );
}
