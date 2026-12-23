import { ActionForm } from "@/components/ActionForm";
import { FilterBar } from "@/components/FilterBar";
import { Icon, type IconName } from "@/components/Icon";
import { LocationFields } from "@/components/LocationFields";
import { Badge, Empty, ListRow, PageHeader, Panel } from "@/components/ui";
import { pageUser } from "@/server/auth/page";
import { can } from "@/server/auth/session";
import { sql } from "@/server/db";
import { LOCATION_TYPE_LABEL, listLocations, type LocationRow } from "@/server/services/locations";
import { createLocationAction } from "./actions";

const ICON: Partial<Record<LocationRow["type"], IconName>> = { site: "home", container: "box", vehicle: "van" };

export const metadata = { title: "Locations" };

/** A site and everything in it, as one flat list; the indent shows what is inside what. */
function Site({ site, byParent, kinds }: { site: LocationRow; byParent: Map<string, LocationRow[]>; kinds: Map<string, number> }) {
  const rows: LocationRow[] = [];
  const walk = (l: LocationRow) => { rows.push(l); for (const k of byParent.get(l.id) ?? []) walk(k); };
  walk(site);
  const inside = rows.length - 1;
  return (
    <details open className="group">
      <summary className="flex min-h-12 cursor-pointer list-none items-center gap-2.5 [&::-webkit-details-marker]:hidden">
        <h2 className="min-w-0 flex-1 font-medium">{site.name}</h2>
        <span className="text-sm text-muted">{inside} place{inside === 1 ? "" : "s"} inside</span>
        <Icon name="chevron" className="h-4 w-4 text-muted transition-transform group-open:rotate-90" />
      </summary>
      <ul className="list-card">
        {rows.map((l) => {
          const n = kinds.get(l.id) ?? 0;
          return (
            <ListRow key={l.id} href={`/locations/${l.id}`} icon={ICON[l.type] ?? "pin"} indent={Math.min(l.depth - site.depth, 5)} title={l.name}
              detail={<>{LOCATION_TYPE_LABEL[l.type]}{l.code && ` · ${l.code}`}{l.is_archived && <> <Badge tone="off">Archived</Badge></>}</>}
              aside={n > 0 ? `${n} kind${n === 1 ? "" : "s"} of kit` : undefined} />
          );
        })}
      </ul>
    </details>
  );
}

export default async function LocationsPage({ searchParams }: PageProps<"/locations">) {
  const user = await pageUser("locations.view");
  const sp = await searchParams;
  const q = typeof sp.q === "string" ? sp.q.trim().toLowerCase() : "";
  const showArchived = sp.archived === "1";
  const all = await listLocations(user, { includeArchived: showArchived });
  const kinds = new Map(
    (await sql<{ id: string; n: number }[]>`
      SELECT home_location_id AS id, count(DISTINCT product_id) AS n
      FROM (SELECT home_location_id, product_id FROM assets WHERE organisation_id = ${user.organisationId} AND retired_at IS NULL
            UNION ALL SELECT home_location_id, product_id FROM stock_balances WHERE organisation_id = ${user.organisationId} AND quantity > 0) k
      GROUP BY 1`).map((r) => [r.id, Number(r.n)]),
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

  const manage = can(user, "locations.manage");
  return (
    <>
      <PageHeader title="Locations" subtitle="Everywhere kit is kept"
        actions={manage ? <span className="lg:hidden"><a href="#add-location" className="btn btn-primary">Add location</a></span> : null} />
      <FilterBar placeholder="Name or code" values={{ q: q || undefined, archived: showArchived ? "1" : undefined }}
        chips={[{ name: "archived", label: "Archived locations", any: "In use", options: [{ value: "1", label: "In use and archived" }] }]} />
      <div className="grid items-start gap-5 lg:grid-cols-[1fr_26rem]">
        <div className="grid min-w-0 gap-4">
          {roots.length ? roots.map((r) => <Site key={r.id} site={r} byParent={byParent} kinds={kinds} />)
            : <Panel><Empty>{q ? "No locations match." : "No locations yet. Add a site to begin."}</Empty></Panel>}
        </div>
        {manage && (
          <Panel id="add-location" title="Add location">
            <ActionForm action={createLocationAction} submitLabel="Add location" resetOnSuccess>
              <LocationFields locations={all.filter((l) => !l.is_archived)} />
            </ActionForm>
          </Panel>
        )}
      </div>
    </>
  );
}
