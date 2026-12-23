import { ActionForm, Field } from "@/components/ActionForm";
import { RoleRows } from "@/components/RoleRows";
import { Badge, ListRow, Panel } from "@/components/ui";
import { fmtDateTime } from "@/lib/format";
import { pageUser } from "@/server/auth/page";
import { sql } from "@/server/db";
import { ROLE_LABELS, type Role } from "@/server/permissions";
import { SectionHeader } from "../SectionHeader";
import { createUserAction } from "../actions";

export const metadata = { title: "People and roles" };

export default async function PeoplePage() {
  const user = await pageUser("users.manage");
  const [users, sites] = await Promise.all([
    sql<{ id: string; email: string; display_name: string; is_active: boolean; last_login_at: Date | null; must_change_password: boolean; roles: { role: Role; site: string | null }[] }[]>`
      SELECT u.id, u.email, u.display_name, u.is_active, u.last_login_at, u.must_change_password,
        coalesce(json_agg(json_build_object('role', r.role, 'site', s.name)) FILTER (WHERE r.id IS NOT NULL), '[]') AS roles
      FROM users u LEFT JOIN user_roles r ON r.user_id = u.id LEFT JOIN locations s ON s.id = r.site_id
      WHERE u.organisation_id = ${user.organisationId} AND u.email NOT LIKE '%@system.invalid'
      GROUP BY u.id ORDER BY u.is_active DESC, lower(u.display_name)`,
    sql<{ id: string; name: string }[]>`SELECT id, name FROM locations WHERE organisation_id = ${user.organisationId} AND type = 'site' AND NOT is_archived ORDER BY sort_order, name`,
  ]);
  return (
    <>
      <SectionHeader title="People and roles" subtitle={`${users.length} ${users.length === 1 ? "person" : "people"}. You can have as many administrators as you like.`}
        actions={<a href="#add-person" className="btn btn-primary">Add a person</a>} />
      <ul className="list-card">
        {users.map((u) => (
          <ListRow key={u.id} href={`/settings/users/${u.id}`} icon="user" title={u.display_name}
            detail={<>
              <span className="block">{u.roles.map((r) => ROLE_LABELS[r.role] + (r.site ? ` (${r.site})` : "")).join(", ") || "No role yet"}</span>
              <span className="block [overflow-wrap:anywhere]">{u.email}</span>
              {(!u.is_active || u.must_change_password) && (
                <span className="mt-1 block">{u.is_active ? <Badge tone="warn">Temporary password</Badge> : <Badge tone="off">Deactivated</Badge>}</span>
              )}
            </>}
            aside={<span className="hidden sm:block">{u.last_login_at ? <>Last signed in<br />{fmtDateTime(u.last_login_at)}</> : "Never signed in"}</span>} />
        ))}
      </ul>
      <Panel id="add-person" title="Add a person" className="mt-5">
        <ActionForm action={createUserAction} submitLabel="Add person" pendingLabel="Adding…" resetOnSuccess className="grid gap-3">
          <Field label="Name" name="displayName"><input id="displayName" name="displayName" className="input" required /></Field>
          <Field label="Email" name="email"><input id="email" name="email" type="email" className="input" required autoComplete="off" /></Field>
          <RoleRows sites={sites} />
        </ActionForm>
        <p className="mt-3 text-sm text-muted">A temporary password is shown once after adding. Pass it on securely; they must change it when they first sign in.</p>
      </Panel>
    </>
  );
}
