import { notFound } from "next/navigation";
import { ActionForm, Field } from "@/components/ActionForm";
import { RoleRows } from "@/components/RoleRows";
import { Badge, Panel } from "@/components/ui";
import { fmtDateTime } from "@/lib/format";
import { pageUser } from "@/server/auth/page";
import { sql } from "@/server/db";
import type { Role } from "@/server/permissions";
import { SectionHeader } from "../../SectionHeader";
import { resetPasswordAction, setActiveAction, updateUserAction } from "../../actions";

export default async function UserPage({ params }: PageProps<"/settings/users/[id]">) {
  const me = await pageUser("users.manage");
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/.test(id)) notFound();
  const [u] = await sql`SELECT * FROM users WHERE id = ${id} AND organisation_id = ${me.organisationId} AND email NOT LIKE '%@system.invalid'`;
  if (!u) notFound();
  const [grants, sites, activity] = await Promise.all([
    sql<{ role: Role; site_id: string | null }[]>`SELECT role, site_id FROM user_roles WHERE user_id = ${id} ORDER BY created_at`,
    sql<{ id: string; name: string }[]>`SELECT id, name FROM locations WHERE organisation_id = ${me.organisationId} AND type = 'site' AND NOT is_archived ORDER BY sort_order, name`,
    sql`SELECT a.occurred_at, a.summary, x.display_name FROM audit_log a LEFT JOIN users x ON x.id = a.user_id
        WHERE a.entity_type = 'user' AND a.entity_id = ${id} ORDER BY a.occurred_at DESC LIMIT 20`,
  ]);
  const self = id === me.id;
  return (
    <>
      <SectionHeader title={u.display_name} back={{ href: "/settings/people", label: "People and roles" }} backAlways
        subtitle={<>{u.email} · last sign-in {u.last_login_at ? fmtDateTime(u.last_login_at) : "never"}{" "}
          {!u.is_active && <Badge tone="off">Deactivated</Badge>}</>} />
      <div className="grid gap-5 lg:grid-cols-2">
        <Panel title="Details and roles">
          <ActionForm keepValues action={updateUserAction} submitLabel="Save" className="grid gap-2">
            <input type="hidden" name="userId" value={id} />
            <Field label="Name" name="displayName"><input id="displayName" name="displayName" defaultValue={u.display_name} className="input" required /></Field>
            <Field label="Email (used to sign in)" name="email"><input id="email" name="email" type="email" defaultValue={u.email} className="input" required /></Field>
            <RoleRows sites={sites} grants={grants} />
          </ActionForm>
        </Panel>
        <div className="grid gap-5 content-start">
          <Panel title="Access">
            <div className="grid gap-4">
              <div>
                <p className="text-sm text-muted mb-1">Sets a new temporary password and signs them out everywhere.</p>
                <ActionForm action={resetPasswordAction} submitLabel="Reset password" pendingLabel="Resetting…" inline submitClass="btn btn-secondary">
                  <input type="hidden" name="userId" value={id} />
                </ActionForm>
              </div>
              {!self && (
                <div>
                  <p className="text-sm text-muted mb-1">{u.is_active ? "Deactivated users can't sign in. Their history is kept." : "Allow this user to sign in again."}</p>
                  <ActionForm action={setActiveAction} submitLabel={u.is_active ? "Deactivate user" : "Reactivate user"} inline submitClass="btn btn-secondary">
                    <input type="hidden" name="userId" value={id} /><input type="hidden" name="active" value={u.is_active ? "0" : "1"} />
                  </ActionForm>
                </div>
              )}
            </div>
          </Panel>
          <Panel title="Account history">
            {activity.length ? <ul className="text-sm space-y-1">{activity.map((a, i) => <li key={i}><span className="text-muted">{fmtDateTime(a.occurred_at)}</span> {a.summary} <span className="text-muted">by {a.display_name ?? "system"}</span></li>)}</ul>
              : <p className="text-sm text-muted">No changes recorded.</p>}
          </Panel>
        </div>
      </div>
    </>
  );
}
