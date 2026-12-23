import Link from "next/link";
import { notFound } from "next/navigation";
import { ActionForm } from "@/components/ActionForm";
import { LocationFields } from "@/components/LocationFields";
import { PrintButton } from "@/components/PrintButton";
import { PrintLabelButton } from "@/components/PrintLabelButton";
import { Badge, Empty, PageHeader, Panel, STATE_LABEL } from "@/components/ui";
import { fmtQty } from "@/lib/format";
import { pageUser } from "@/server/auth/page";
import { can } from "@/server/auth/session";
import { sql } from "@/server/db";
import { LOCATION_TYPE_LABEL, listLocations, locationContents } from "@/server/services/locations";
import { archiveLocationAction, updateLocationAction } from "../actions";

export default async function LocationPage({ params }: PageProps<"/locations/[id]">) {
  const user = await pageUser("locations.view");
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/.test(id)) notFound();
  const [loc] = await sql`SELECT *, location_breadcrumb(id) AS crumb FROM locations WHERE id = ${id} AND organisation_id = ${user.organisationId}`;
  if (!loc) notFound();
  const children = await sql`SELECT id, name, type FROM locations WHERE parent_id = ${id} AND NOT is_archived ORDER BY sort_order, name`;
  const { assets, stock } = await locationContents(user, id);
  const all = (await listLocations(user)).filter((l) => l.id !== id && !l.crumb.startsWith(loc.crumb + " → "));

  return (
    <>
      <PageHeader
        title={loc.name}
        subtitle={<>{loc.crumb} · {LOCATION_TYPE_LABEL[loc.type as keyof typeof LOCATION_TYPE_LABEL]}{loc.code ? ` · ${loc.code}` : ""}{loc.is_archived ? " · Archived" : ""}</>}
        actions={<div className="flex flex-wrap items-start gap-2 no-print"><PrintLabelButton targets={[{ kind: "location", id }]} /><Link href={`/labels?kind=locations&under=${id}`} className="btn btn-secondary">All labels here</Link><PrintButton label="Print location inventory" /></div>}
      />
      {loc.access_instructions && <p className="mb-4 text-sm"><strong>Access:</strong> {loc.access_instructions}</p>}
      <div className="grid gap-5">
        {children.length > 0 && (
          <Panel title="Inside this location">
            <ul className="flex flex-wrap gap-2">
              {children.map((c) => (
                <li key={c.id}><Link className="btn btn-secondary" href={`/locations/${c.id}`}>{c.name}</Link></li>
              ))}
            </ul>
          </Panel>
        )}
        <Panel title="Individually tracked equipment">
          {assets.length ? (
            <div className="overflow-x-auto"><table className="tbl">
              <thead><tr><th>Asset</th><th>Equipment</th><th>Status</th><th>Home location</th><th>Current location</th></tr></thead>
              <tbody>
                {assets.map((a) => (
                  <tr key={a.id}>
                    <td className="font-mono">{a.asset_code}</td>
                    <td><Link className="hover:underline" href={`/inventory/${a.product_id}`}>{a.product_name}</Link></td>
                    <td className="space-x-1">
                      <Badge tone={STATE_LABEL[a.state].tone}>{STATE_LABEL[a.state].label}</Badge>
                      {a.condition !== "good" && <Badge tone="bad">{a.condition}</Badge>}
                      {a.misplaced && a.state === "stored" && <Badge tone="warn">Not in home location</Badge>}
                    </td>
                    <td>{a.home_crumb}</td>
                    <td>{a.current_crumb ?? "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table></div>
          ) : <Empty>No individually tracked equipment here.</Empty>}
        </Panel>
        <Panel title="Quantity stock">
          {stock.length ? (
            <div className="overflow-x-auto"><table className="tbl">
              <thead><tr><th>Equipment</th><th className="num">Qty</th><th>Status</th><th>Home location</th><th>Current location</th></tr></thead>
              <tbody>
                {stock.map((s, i) => (
                  <tr key={i}>
                    <td><Link className="hover:underline" href={`/inventory/${s.product_id}`}>{s.product_name}</Link></td>
                    <td className="num">{fmtQty(s.quantity, s.unit)}</td>
                    <td className="space-x-1">
                      <Badge tone={STATE_LABEL[s.state].tone}>{STATE_LABEL[s.state].label}</Badge>
                      {s.misplaced && s.state === "stored" && <Badge tone="warn">Not in home location</Badge>}
                    </td>
                    <td>{s.home_crumb}</td>
                    <td>{s.current_crumb ?? (s.event_name ? `At event: ${s.event_name}` : "—")}</td>
                  </tr>
                ))}
              </tbody>
            </table></div>
          ) : <Empty>No quantity stock here.</Empty>}
        </Panel>
        {can(user, "locations.manage", loc.site_id) && !loc.is_archived && (
          <Panel title="Edit location">
            <ActionForm keepValues action={updateLocationAction} submitLabel="Save changes">
              <input type="hidden" name="id" value={id} />
              <LocationFields locations={all} value={{ name: loc.name, type: loc.type, parentId: loc.parent_id, code: loc.code, description: loc.description, accessInstructions: loc.access_instructions, sortOrder: loc.sort_order }} />
            </ActionForm>
            <div className="mt-6 border-t border-line pt-4">
              <p className="text-sm text-muted mb-2">Locations are archived rather than deleted so history stays intact. Only empty locations can be archived.</p>
              <ActionForm action={archiveLocationAction} submitLabel="Archive location" submitClass="btn btn-danger" inline>
                <input type="hidden" name="id" value={id} />
              </ActionForm>
            </div>
          </Panel>
        )}
      </div>
    </>
  );
}
