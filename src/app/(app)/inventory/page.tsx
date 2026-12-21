import Link from "next/link";
import { ActionForm, Field } from "@/components/ActionForm";
import { Badge, Empty, LinkButton, PageHeader, Panel } from "@/components/ui";
import { fmtQty } from "@/lib/format";
import { pageUser } from "@/server/auth/page";
import { can } from "@/server/auth/session";
import { sql } from "@/server/db";
import { inventoryList, listCategories } from "@/server/services/catalogue";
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
  return (
    <>
      <PageHeader
        title="Inventory"
        subtitle={`${rows.length} equipment line${rows.length === 1 ? "" : "s"}${rows.length === 500 ? " (first 500, refine your search)" : ""}`}
        actions={can(user, "catalogue.manage") ? <LinkButton href="/inventory/new" variant="primary">New equipment</LinkButton> : null}
      />
      <form className="no-print grid gap-2 sm:grid-cols-3 lg:grid-cols-6 mb-4 items-end" role="search">
        <div className="field lg:col-span-2"><label htmlFor="iq">Search</label><input id="iq" name="q" defaultValue={f.q} placeholder="Name, code, asset tag, serial, barcode" className="input" /></div>
        <div className="field"><label htmlFor="isite">Site</label>
          <select id="isite" name="site" defaultValue={f.siteId ?? ""} className="input"><option value="">All sites</option>{sites.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</select></div>
        <div className="field"><label htmlFor="icat">Category</label>
          <select id="icat" name="category" defaultValue={f.categoryId ?? ""} className="input"><option value="">All categories</option>{cats.map((c) => <option key={c.id} value={c.id}>{c.label}</option>)}</select></div>
        <div className="field"><label htmlFor="istatus">Status</label>
          <select id="istatus" name="status" defaultValue={f.status ?? ""} className="input">
            <option value="">Any</option><option value="out">Some out at events</option><option value="awaiting">Awaiting inspection/put-away</option>
            <option value="misplaced">Not in home location</option><option value="unavailable">Damaged / missing</option><option value="low">Below minimum stock</option>
          </select></div>
        <div className="flex gap-2">
          <select name="tracking" aria-label="Tracking type" defaultValue={f.tracking ?? ""} className="input"><option value="">All types</option><option value="serialised">Individual</option><option value="bulk">Quantity</option><option value="consumable">Consumable</option></select>
          <button className="btn btn-secondary">Apply</button>
        </div>
      </form>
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
        ) : <Empty>No equipment matches. {can(user, "catalogue.manage") && <Link className="underline" href="/inventory/new">Add equipment</Link>}</Empty>}
      </Panel>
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
