import Link from "next/link";
import { redirect } from "next/navigation";
import { ActionForm, Field } from "@/components/ActionForm";
import { PageHeader, Panel } from "@/components/ui";
import { logoutAction } from "@/server/auth/actions";
import { getCurrentUser } from "@/server/auth/session";
import { changePasswordAction } from "../settings/actions";

export const metadata = { title: "My account" };

export default async function AccountPage() {
  // Not pageUser(): this page must stay reachable while a temporary password is in force.
  const u = await getCurrentUser();
  if (!u) redirect("/login");
  return (
    <>
      <PageHeader title="My account" subtitle={`${u.displayName} · ${u.email}`}
        actions={<form action={logoutAction}><button className="btn btn-secondary">Sign out</button></form>} />
      {u.mustChangePassword && (
        <p className="text-sm bg-warn-bg text-warn rounded p-2 mb-4">You signed in with a temporary password. Please choose your own password to continue.</p>
      )}
      <Panel title="Change password" className="max-w-lg">
        <ActionForm action={changePasswordAction} submitLabel="Change password" pendingLabel="Changing…" resetOnSuccess className="grid gap-2">
          <Field label="Current password" name="current"><input id="current" name="current" type="password" autoComplete="current-password" className="input" required /></Field>
          <Field label="New password" name="next" hint="At least 10 characters."><input id="next" name="next" type="password" autoComplete="new-password" minLength={10} className="input" required /></Field>
          <Field label="Confirm new password" name="confirm"><input id="confirm" name="confirm" type="password" autoComplete="new-password" minLength={10} className="input" required /></Field>
        </ActionForm>
        {u.mustChangePassword && <p className="text-sm mt-3"><Link href="/" className="underline">Continue to the dashboard</Link> once your password is changed.</p>}
      </Panel>
    </>
  );
}
