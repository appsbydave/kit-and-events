import { fmtQty } from "@/lib/format";
import { pageUser } from "@/server/auth/page";
import { sql } from "@/server/db";
import { eventBuiltIn } from "@/server/services/built-in";
import { eventExtras } from "@/server/services/extras";
import { loadPrintEvent, PrintSheet } from "../shared";

export const metadata = { title: "Kit list" };

interface Req { id: string; source_label: string | null; source: string; name: string; code: string; unit: string; quantity: number; is_optional: boolean; notes: string | null }

export default async function KitListPrint({ params }: PageProps<"/events/[id]/print/kit-list">) {
  const user = await pageUser("events.view");
  const { id } = await params;
  const e = await loadPrintEvent(user, id);
  const reqs = await sql<Req[]>`
    SELECT r.id, r.source_label, r.source, p.name, p.code, p.unit, r.quantity::float8 AS quantity, r.is_optional, r.notes
    FROM event_requirements r JOIN products p ON p.id = r.product_id
    WHERE r.event_id = ${e.id}
    ORDER BY (r.source = 'direct'), r.source_label NULLS LAST, p.name`;
  // Asset tags reserved for this event, shown against their product.
  const assets = await sql<{ code: string; tags: string[] }[]>`
    SELECT p.code, array_agg(x.asset_code ORDER BY x.asset_code) AS tags
    FROM allocations a JOIN assets x ON x.id = a.asset_id JOIN products p ON p.id = a.product_id
    WHERE a.event_id = ${e.id} AND a.status <> 'released' GROUP BY p.code`;
  const tagsByCode = new Map(assets.map((a) => [a.code, a.tags]));

  const fixed = await eventBuiltIn(sql, user, e.id);
  const extras = await eventExtras(sql, user, e.id);

  const groups = new Map<string, Req[]>();
  for (const r of reqs) {
    const label = r.source === "direct" || !r.source_label ? "Individual items" : r.source_label;
    groups.set(label, [...(groups.get(label) ?? []), r]);
  }

  return (
    <PrintSheet e={e} title="Kit list" user={user} tab="kit">
      {reqs.length + extras.length === 0 && <p className="text-sm my-4">No equipment is on this event&apos;s kit list yet.</p>}
      {[...groups.entries()].map(([label, rows]) => (
        <section key={label} className="mb-4">
          <h2 className="font-semibold text-sm bg-off-bg px-2 py-1 border border-line">{label}</h2>
          <table className="tbl w-full text-sm">
            <thead><tr><th>Item</th><th className="num w-20">Qty</th><th className="w-12 text-center">Out</th><th className="w-12 text-center">Back</th><th className="w-44">Notes</th></tr></thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id}>
                  <td>
                    <div className="font-medium">{r.name}{r.is_optional && <span className="text-xs font-normal"> (optional)</span>}</div>
                    <div className="text-xs font-mono">{r.code}{tagsByCode.has(r.code) ? ` · ${tagsByCode.get(r.code)!.join(", ")}` : ""}</div>
                  </td>
                  <td className="num">{fmtQty(r.quantity, r.unit)}</td>
                  <td className="text-center"><span className="checkbox-box" aria-label="Out" /></td>
                  <td className="text-center"><span className="checkbox-box" aria-label="Back" /></td>
                  <td className="text-xs">{r.notes}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      ))}
      {extras.length > 0 && (
        <section className="mb-4">
          <h2 className="font-semibold text-sm bg-off-bg px-2 py-1 border border-line">One-off items for this event</h2>
          <table className="tbl w-full text-sm">
            <thead><tr><th>Item</th><th className="num w-20">Qty</th><th className="w-12 text-center">Out</th><th className="w-12 text-center">Back</th><th className="w-44">Collect from</th></tr></thead>
            <tbody>{extras.map((x) => (
              <tr key={x.id}><td className="font-medium">{x.name}</td><td className="num">{fmtQty(x.quantity)}</td>
                <td className="text-center"><span className="checkbox-box" aria-label="Out" /></td><td className="text-center"><span className="checkbox-box" aria-label="Back" /></td>
                <td className="text-xs">{x.place}</td></tr>
            ))}</tbody>
          </table>
        </section>
      )}
      {fixed.length > 0 && (
        <section className="mb-4">
          <h2 className="font-semibold text-sm bg-off-bg px-2 py-1 border border-line">Already at the venue (built in)</h2>
          <table className="tbl w-full text-sm">
            <thead><tr><th>Item</th><th className="num w-20">Qty</th><th className="w-44">Notes</th></tr></thead>
            <tbody>{fixed.map((f) => (
              <tr key={f.productId}><td className="font-medium">{f.name}</td><td className="num">{fmtQty(f.quantity, f.unit)}</td><td className="text-xs">{f.unavailable > 0 ? `${fmtQty(f.unavailable)} not working or not in place` : ""}</td></tr>
            ))}</tbody>
          </table>
        </section>
      )}
    </PrintSheet>
  );
}
