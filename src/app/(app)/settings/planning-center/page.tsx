import Link from "next/link";
import { ActionForm, Field } from "@/components/ActionForm";
import { Panel } from "@/components/ui";
import { fmtDateTime } from "@/lib/format";
import { pageUser } from "@/server/auth/page";
import { getConnection } from "@/server/services/planning-center";
import { SectionHeader } from "../SectionHeader";
import { connectPlanningCenterAction, disconnectPlanningCenterAction } from "../actions";

export const metadata = { title: "Planning Center" };

export default async function PlanningCenterSettingsPage() {
  const user = await pageUser("settings.manage");
  const pco = await getConnection(user);
  return (
    <>
      <SectionHeader title="Planning Center" subtitle="Bring in events from Calendar and Services" />
      <Panel>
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
    </>
  );
}
