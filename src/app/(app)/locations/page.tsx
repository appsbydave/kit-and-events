import Link from "next/link";
import { ActionForm } from "@/components/ActionForm";
import { LocationFields } from "@/components/LocationFields";
import { Badge, Empty, PageHeader, Panel } from "@/components/ui";
import { pageUser } from "@/server/auth/page";
import { can } from "@/server/auth/session";
import { sql } from "@/server/db";
import { LOCATION_TYPE_LABEL, listLocations, type LocationRow } from "@/server/services/locations";
import { createLocationAction } from "./actions";

export const metadata = { title: "Locations" };

function Tree({ nodes, byParent, counts, q }: { nodes: LocationRow[]; byParent: Map<string, LocationRow[]>; counts: Map<string, number>; q: string }) {
  return (
    <ul className="pl-4 border-l border-line ml-2">
      {nodes.map((n) => {
        const kids = byParent.get(n.id) ?? [];
        const label = (
          <span className="inline-flex items-center gap-2 py-1">
            <Link href={`/locations/${n.id}`} className="font-medium hover:underline">{n.name}</Link>
            <span className="text-xs text-muted">{LOCATION_TYPE_LABEL[n.type]}</span>
            {n.code && <span className="text-xs font-mono text-muted">{n.code}</span>}
            {counts.get(n.id) ? <span className="text-xs text-muted">· {counts.get(n.id)} item lines</span> : null}
            {n.is_archived && <Badge tone="off">Archived</Badge>}
          </span>
        );
        return (
          <li key={n.id}>
            {kids.length ? (
              <>
                <div className="pl-4">{label}</div>
                {/* The toggle is separate from the link: interactive controls can't be nested inside <summary>. */}
                <details open={n.depth < 2 || q !== ""} className="ml-4">
                  <summary className="cursor-pointer text-xs text-muted">Inside {n.name} ({kids.length})</summary>
                  <Tree nodes={kids} byParent={byParent} counts={counts} q={q} />
                </details>
              </>
            ) : (
              <div className="pl-4">{label}</div>
            )}
          </li>
        );
      })}
    </ul>
  );
}

export default async function LocationsPage({ searchParams }: PageProps<"/locations">) {
  const user = await pageUser("locations.view");
  const sp = await searchParams;
  const q = typeof sp.q === "string" ? sp.q.trim().toLowerCase() : "";
  const showArchived = sp.archived === "1";
  const all = await listLocations(user, { includeArchived: showArchived });
  const counts = new Map(
    (await sql<{ id: string; n: number }[]>`
      SELECT l.id, (SELECT count(*) FROM assets a WHERE a.home_location_id = l.id AND a.retired_at IS NULL)
                 + (SELECT count(*) FROM stock_balances b WHERE b.home_location_id = l.id) AS n
      FROM locations l WHERE l.organisation_id = ${user.organisationId}`).map((r) => [r.id, Number(r.n)]),
  );
  // Search keeps matches and their ancestors so the tree still reads correctly.
  let visible: LocationRow[] = all;
  if (q) {
    const keep = new Set<string>();
    const byId = new Map(all.map((l) => [l.id, l]));
    for (const l of all)
      if (l.name.toLowerCase().includes(q) || (l.code ?? "").toLowerCase().includes(q)) {
        let cur: LocationRow | undefined = l;
        while (cur) { keep.add(cur.id); cur = cur.parent_id ? byId.get(cur.parent_id) : undefined; }
      }
    visible = all.filter((l) => keep.has(l.id));
  }
  const byParent = new Map<string, LocationRow[]>();
  for (const l of visible) if (l.parent_id) byParent.set(l.parent_id, [...(byParent.get(l.parent_id) ?? []), l]);
  const roots = visible.filter((l) => !l.parent_id);

  return (
    <>
      <PageHeader title="Locations" subtitle="Sites, buildings, rooms, cupboards, shelves, boxes and vehicles" />
      <div className="grid gap-5 lg:grid-cols-[1fr_26rem]">
        <Panel title="Location tree">
          <form className="flex gap-2 mb-3 no-print" role="search">
            <label htmlFor="lq" className="sr-only">Search locations</label>
            <input id="lq" name="q" defaultValue={q} placeholder="Search locations" className="input" />
            <label className="inline-flex items-center gap-1 text-sm whitespace-nowrap">
              <input type="checkbox" name="archived" value="1" defaultChecked={showArchived} /> Archived
            </label>
            <button className="btn btn-secondary">Filter</button>
          </form>
          {roots.length ? <div className="-ml-6"><Tree nodes={roots} byParent={byParent} counts={counts} q={q} /></div> : <Empty>No locations yet. Add a site to begin.</Empty>}
        </Panel>
        {can(user, "locations.manage") && (
          <Panel title="Add location">
            <ActionForm action={createLocationAction} submitLabel="Add location" resetOnSuccess>
              <LocationFields locations={all.filter((l) => !l.is_archived)} />
            </ActionForm>
          </Panel>
        )}
      </div>
    </>
  );
}
