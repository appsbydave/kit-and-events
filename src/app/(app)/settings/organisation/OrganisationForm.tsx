import { ActionForm, Field } from "@/components/ActionForm";
import { Panel } from "@/components/ui";
import type { CurrentUser } from "@/server/auth/session";
import { getOrganisation } from "@/server/services/organisation";
import { updateOrganisationAction } from "../actions";

export async function OrganisationForm({ user }: { user: CurrentUser }) {
  const org = await getOrganisation(user);
  return (
    <Panel>
      <ActionForm action={updateOrganisationAction} submitLabel="Save changes" className="grid gap-4">
        <Field label="Organisation name" name="name"><input id="name" name="name" className="input" required defaultValue={org.name} /></Field>
        <Field label="App name" name="appName" hint="Shown at the top of every page on a computer"><input id="appName" name="appName" className="input" required defaultValue={org.app_name} /></Field>
        <Field label="Logo" name="logo" hint="PNG, JPEG or WebP, up to 200 KB">
          <input id="logo" name="logo" type="file" accept="image/png,image/jpeg,image/webp" className="input" /></Field>
        {org.logo_url && (
          <div className="flex items-center gap-4">
            {/* eslint-disable-next-line @next/next/no-img-element -- inline data URL logo */}
            <img src={org.logo_url} alt="Current logo" className="h-12 w-auto rounded border border-line p-1" />
            <label className="flex min-h-11 items-center gap-2.5 text-sm"><input type="checkbox" name="removeLogo" value="1" className="h-5 w-5" /> Remove logo</label>
          </div>
        )}
      </ActionForm>
    </Panel>
  );
}
