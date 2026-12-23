import { ROLE_LABELS, type Role } from "@/server/permissions";

/** Up to 3 role rows (role + optional site limit). Blank rows are ignored. */
export function RoleRows({ sites, grants = [] }: { sites: { id: string; name: string }[]; grants?: { role: Role; site_id: string | null }[] }) {
  const rows = [...grants, ...Array(Math.max(0, 3 - grants.length)).fill(null)].slice(0, Math.max(3, grants.length));
  return (
    <fieldset className="grid gap-2">
      <legend className="text-sm font-medium mb-1">Roles</legend>
      {rows.map((g, i) => (
        <div key={i} className="grid grid-cols-2 gap-2">
          <select name={`role_${i}`} aria-label={`Role ${i + 1}`} defaultValue={g?.role ?? ""} className="input">
            <option value="">{i === 0 ? "Choose a role…" : "(no extra role)"}</option>
            {Object.entries(ROLE_LABELS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
          </select>
          <select name={`site_${i}`} aria-label={`Site for role ${i + 1}`} defaultValue={g?.site_id ?? ""} className="input">
            <option value="">All sites</option>
            {sites.map((s) => <option key={s.id} value={s.id}>Only {s.name}</option>)}
          </select>
        </div>
      ))}
      <span className="hint">Administrators can manage users and settings. With a site limit, they can look at everything but only change things at that site. Limited roles can&rsquo;t manage people, settings, the equipment list or imports.</span>
    </fieldset>
  );
}
