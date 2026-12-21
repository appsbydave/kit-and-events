import Link from "next/link";
import { ActionForm, Field } from "@/components/ActionForm";
import { RoleRows } from "@/components/RoleRows";
import { Badge, PageHeader, Panel } from "@/components/ui";
import { fmtDateTime } from "@/lib/format";
import { pageUser } from "@/server/auth/page";
import { can } from "@/server/auth/session";
import { getOrganisation } from "@/server/services/organisation";
import { getConnection } from "@/server/services/planning-center";
import { sql } from "@/server/db";
import { ROLE_LABELS, type Role } from "@/server/permissions";
import { connectPlanningCenterAction, createUserAction, disconnectPlanningCenterAction, updateOrganisationAction } from "./actions";

export const metadata = { title: "Settings" };

export default async function SettingsPage() {
  const user = await pageUser("users.manage");
  const [org, pco, users, sites] = await Promise.all([
    getOrganisation(user),
    getConnection(user),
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
      <PageHeader title="Settings" subtitle="Organisation, branding, users and roles. You can have as many administrators as you like." />
      {can(user, "settings.manage") && (
        <Panel title="Organisation and branding" className="mb-5">
          <ActionForm action={updateOrganisationAction} submitLabel="Save settings" className="grid gap-3 md:grid-cols-2">
            <Field label="Organisation name" name="name"><input id="name" name="name" className="input" required defaultValue={org.name} /></Field>
            <Field label="App name (shown at the top)" name="appName"><input id="appName" name="appName" className="input" required defaultValue={org.app_name} /></Field>
            <Field label="Default turnaround for new events (minutes)" name="defaultTurnaroundMinutes" hint="Time after return for checking kit before it can be booked again">
              <input id="defaultTurnaroundMinutes" name="defaultTurnaroundMinutes" type="number" min="0" className="input" required defaultValue={org.default_turnaround_minutes} /></Field>
            <Field label="Logo (PNG, JPEG or WebP, up to 200 KB)" name="logo">
              <input id="logo" name="logo" type="file" accept="image/png,image/jpeg,image/webp" className="input" /></Field>
            {org.logo_url && (
              <div className="flex items-center gap-3 md:col-span-2">
                {/* eslint-disable-next-line @next/next/no-img-element -- inline data URL logo */}
                <img src={org.logo_url} alt="Current logo" className="h-10 w-auto border border-line p-1 rounded" />
                <label className="text-sm flex items-center gap-2"><input type="checkbox" name="removeLogo" value="1" /> Remove logo</label>
              </div>
            )}
          </ActionForm>
        </Panel>
      )}
      {can(user, "settings.manage") && (
        <Panel title="Planning Center" className="mb-5">
          {pco.connected ? (
            <div className="grid gap-2 text-sm">
              <p>Connected{pco.by && <> by {pco.by}</>}{pco.connectedAt && <> on {fmtDateTime(pco.connectedAt)}</>} (Client ID <span className="font-mono">{pco.appId}</span>).
                Event managers can now <Link href="/events/planning-center" className="underline">import events from Planning Center</Link>.</p>
              <ActionForm action={disconnectPlanningCenterAction} submitLabel="Disconnect" submitClass="btn btn-secondary">
                <p className="text-xs text-muted">Disconnecting keeps events already imported.</p>
              </ActionForm>
            </div>
          ) : (
            <ActionForm action={connectPlanningCenterAction} submitLabel="Connect Planning Center" pendingLabel="Checking…" className="grid gap-3 md:grid-cols-2">
              <p className="text-sm md:col-span-2">
                While signed in to Planning Center as someone who can see Calendar and/or Services, open{" "}
                <a href="https://api.planningcenteronline.com/personal_access_tokens" className="underline" target="_blank" rel="noreferrer">api.planningcenteronline.com/personal_access_tokens</a>,
                press <strong>Create token</strong>, then paste its <strong>Client ID</strong> and <strong>Secret</strong> here. Planning Center shows the secret only once.
                It is stored here encrypted and never shown again. (Don&apos;t use an &ldquo;OAuth application&rdquo;: its ID and secret won&apos;t work.)
              </p>
              <Field label="Client ID" name="pcoAppId"><input id="pcoAppId" name="pcoAppId" className="input font-mono" required autoComplete="off" spellCheck={false} autoCapitalize="off" autoCorrect="off" /></Field>
              <Field label="Secret" name="pcoSecret"><input id="pcoSecret" name="pcoSecret" type="password" className="input font-mono" required autoComplete="new-password" spellCheck={false} autoCapitalize="off" autoCorrect="off" /></Field>
            </ActionForm>
          )}
        </Panel>
      )}
      <div className="grid gap-5 lg:grid-cols-[2fr_1fr]">
        <Panel title={`Users (${users.length})`}>
          <div className="overflow-x-auto -m-4"><table className="tbl">
            <thead><tr><th>Name</th><th>Roles</th><th>Last sign-in</th></tr></thead>
            <tbody>{users.map((u) => (
              <tr key={u.id}>
                <td><Link href={`/settings/users/${u.id}`} className="font-medium hover:underline">{u.display_name}</Link>
                  <div className="text-xs text-muted">{u.email}</div>
                  {!u.is_active && <Badge tone="off">Deactivated</Badge>} {u.must_change_password && u.is_active && <Badge tone="warn">Temporary password</Badge>}</td>
                <td className="text-sm">{u.roles.map((r) => ROLE_LABELS[r.role] + (r.site ? ` (${r.site})` : "")).join(", ") || "None"}</td>
                <td>{u.last_login_at ? fmtDateTime(u.last_login_at) : "Never"}</td>
              </tr>
            ))}</tbody>
          </table></div>
        </Panel>
        <Panel title="Add a user">
          <ActionForm action={createUserAction} submitLabel="Add user" pendingLabel="Adding…" resetOnSuccess className="grid gap-2">
            <Field label="Name" name="displayName"><input id="displayName" name="displayName" className="input" required /></Field>
            <Field label="Email" name="email"><input id="email" name="email" type="email" className="input" required autoComplete="off" /></Field>
            <RoleRows sites={sites} />
          </ActionForm>
          <p className="text-xs text-muted mt-3">A temporary password is shown once after adding. Pass it on securely; they must change it when they first sign in.</p>
        </Panel>
      </div>
    </>
  );
}
