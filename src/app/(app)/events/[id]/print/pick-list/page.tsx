import { fmtQty } from "@/lib/format";
import { pageUser } from "@/server/auth/page";
import { sql } from "@/server/db";
import { eventExtras } from "@/server/services/extras";
import { requirementStatus } from "@/server/services/reservations";
import { eventLines } from "../../ops";
import { loadPrintEvent, PrintSheet } from "../shared";

export const metadata = { title: "Pick list" };

interface Row { key: string; name: string; code: string; asset: string | null; qty: number; unit: string; note: string | null; handling: string | null }

export default async function PickListPrint({ params }: PageProps<"/events/[id]/print/pick-list">) {
  const user = await pageUser("events.view");
  const { id } = await params;
  const e = await loadPrintEvent(user, id);
  const [lines, status, extras] = await Promise.all([eventLines(e.id), requirementStatus(sql, user, e.id), eventExtras(sql, user, e.id)]);

  // Only what is still to be picked, grouped by where it is, in route order.
  const groups = new Map<string, { crumb: string; key: string; rows: Row[] }>();
  const add = (key: string, crumb: string, row: Row) => {
    const g = groups.get(crumb) ?? { crumb, key, rows: [] };
    g.rows.push(row);
    groups.set(crumb, g);
  };
  let alreadyPicked = 0;
  for (const l of lines) {
    if (l.status === "released") continue;
    const remaining = l.quantity - l.qty_picked;
    if (remaining <= 0) { alreadyPicked++; continue; }
    const base = { name: l.name, code: l.code, unit: l.unit, handling: l.handling_instructions };
    if (l.asset_id) {
      const crumb = l.asset_crumb ?? l.pool_crumb;
      add(l.route_key, crumb, { ...base, key: l.id, asset: l.asset_code, qty: 1, note: crumb !== l.pool_crumb ? `Home: ${l.pool_crumb}` : null });
      continue;
    }
    let left = remaining;
    for (const s of l.sources) {
      if (left <= 0) break;
      const take = Math.min(left, s.quantity);
      left -= take;
      add(s.route_key, s.crumb, { ...base, key: l.id + s.location_id, asset: null, qty: take, note: s.location_id !== l.pool_location_id ? `Home: ${l.pool_crumb}` : null });
    }
    if (left > 0) add(l.route_key, l.pool_crumb, { ...base, key: l.id + "-none", asset: null, qty: left, note: "Not found in store: check with the storekeeper" });
  }
  for (const x of extras) {
    if (x.status !== "needed") { alreadyPicked++; continue; }
    add(x.route_key, x.place ?? "No location given", { key: x.id, name: x.name, code: "One-off item", asset: null, qty: x.quantity, unit: "each", note: null, handling: null });
  }
  const sorted = [...groups.values()].sort((a, b) => a.key.localeCompare(b.key));
  const shortages = status.filter((s) => s.shortage > 0);

  return (
    <PrintSheet e={e} title="Pick list" user={user} tab="pick">
      {sorted.length === 0 && <p className="text-sm my-4">Nothing left to pick.{alreadyPicked ? ` ${alreadyPicked} lines are already picked.` : ""}</p>}
      {sorted.map((g) => (
        <section key={g.crumb} className="mb-4">
          <h2 className="font-semibold text-sm bg-off-bg px-2 py-1 border border-line">{g.crumb}</h2>
          <table className="tbl w-full text-sm">
            <thead><tr><th className="w-8">Picked</th><th>Item</th><th className="w-28">Asset / code</th><th className="num w-20">Qty</th><th className="w-40">Notes</th></tr></thead>
            <tbody>
              {g.rows.map((r) => (
                <tr key={r.key}>
                  <td><span className="checkbox-box" aria-label="Picked" /></td>
                  <td><div className="font-medium">{r.name}</div>{r.handling && <div className="text-xs">▲ {r.handling}</div>}</td>
                  <td className="font-mono text-xs">{r.asset ?? r.code}</td>
                  <td className="num">{fmtQty(r.qty, r.unit)}</td>
                  <td className="text-xs">{r.note}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      ))}
      {shortages.length > 0 && (
        <section className="avoid-break mt-4 border-2 border-bad p-2">
          <h2 className="font-semibold text-sm">Shortages: not reserved, so not on this list</h2>
          <ul className="text-sm list-disc pl-5">
            {shortages.map((s) => <li key={s.productId}>{s.productName} ({s.productCode}): short {fmtQty(s.shortage)} of {fmtQty(s.required)}</li>)}
          </ul>
        </section>
      )}
      {alreadyPicked > 0 && sorted.length > 0 && <p className="text-xs text-muted mt-2">{alreadyPicked} lines are already picked and are not listed.</p>}
    </PrintSheet>
  );
}
