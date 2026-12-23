import { ActionForm, Field } from "@/components/ActionForm";
import { Panel } from "@/components/ui";
import { pageUser } from "@/server/auth/page";
import { getOrganisation } from "@/server/services/organisation";
import { SectionHeader } from "../SectionHeader";
import { updateEventDefaultsAction } from "../actions";

export const metadata = { title: "Event defaults" };

export default async function EventDefaultsPage() {
  const user = await pageUser("settings.manage");
  const org = await getOrganisation(user);
  return (
    <>
      <SectionHeader title="Event defaults" subtitle="Used for new events. You can change it on each event." />
      <Panel>
        <ActionForm keepValues action={updateEventDefaultsAction} submitLabel="Save changes">
          <Field label="Turnaround time (minutes)" name="defaultTurnaroundMinutes" hint="How long to allow for checking kit after it comes back, before it can be booked again">
            <input id="defaultTurnaroundMinutes" name="defaultTurnaroundMinutes" type="number" inputMode="numeric" min="0" className="input !w-40" required defaultValue={org.default_turnaround_minutes} /></Field>
        </ActionForm>
      </Panel>
    </>
  );
}
