import { ActionForm } from "@/components/ActionForm";
import { EventFields } from "@/components/EventFields";
import { PageHeader, Panel } from "@/components/ui";
import { pageUser } from "@/server/auth/page";
import { sql } from "@/server/db";
import { createEventAction } from "../actions";

export const metadata = { title: "New event" };

export default async function NewEvent() {
  const user = await pageUser("events.manage");
  const sites = await sql<{ id: string; name: string }[]>`SELECT id, name FROM locations WHERE organisation_id = ${user.organisationId} AND type = 'site' AND NOT is_archived ORDER BY sort_order, name`;
  return (
    <>
      <PageHeader title="New event" subtitle="Save the details, then build the kit list." />
      <Panel>
        <ActionForm action={createEventAction} submitLabel="Create event and build kit list">
          <EventFields sites={sites} />
        </ActionForm>
      </Panel>
    </>
  );
}
