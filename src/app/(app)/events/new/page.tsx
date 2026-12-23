import Link from "next/link";
import { ActionForm } from "@/components/ActionForm";
import { EventFields, type EventValue } from "@/components/EventFields";
import { PageHeader, Panel } from "@/components/ui";
import { dateToLondonLocal, londonLocalToDate } from "@/lib/format";
import { pageUser } from "@/server/auth/page";
import { sql } from "@/server/db";
import { limitedSites } from "@/server/permissions";
import { createEventAction } from "../actions";

export const metadata = { title: "New event" };

const MIN = 60_000;

/** Tomorrow's date (YYYY-MM-DD) in London. */
const londonTomorrow = () => dateToLondonLocal(new Date(Date.now() + 24 * 60 * MIN)).slice(0, 10);

export default async function NewEvent({ searchParams }: PageProps<"/events/new">) {
  const user = await pageUser("events.manage");
  const sp = await searchParams;
  const templateId = typeof sp.template === "string" && /^[0-9a-f-]{36}$/.test(sp.template) ? sp.template : null;
  const [sites, templates, [org]] = await Promise.all([
    sql<{ id: string; name: string }[]>`SELECT id, name FROM locations WHERE organisation_id = ${user.organisationId} AND type = 'site' AND NOT is_archived ORDER BY sort_order, name`,
    sql`SELECT id, name, event_type, default_duration_minutes, default_prep_minutes, default_return_minutes
        FROM event_templates WHERE organisation_id = ${user.organisationId} AND NOT is_archived ORDER BY lower(name)`,
    sql<{ default_turnaround_minutes: number }[]>`SELECT default_turnaround_minutes FROM organisations WHERE id = ${user.organisationId}`,
  ]);
  const t = templates.find((x) => x.id === templateId);

  // With a template, suggest times from its defaults, starting tomorrow at 10:00 London time.
  // Someone limited to one site can only create events there, so start with it chosen.
  let v: EventValue = { site_id: limitedSites(user.grants, "events.manage")?.[0], turnaround_minutes: org.default_turnaround_minutes };
  if (t) {
    const tomorrow = londonTomorrow();
    const start = londonLocalToDate(`${tomorrow}T10:00`);
    const end = new Date(start.getTime() + (t.default_duration_minutes ?? 120) * MIN);
    v = {
      ...v, event_type: t.event_type, start_at: start, end_at: end,
      prep_start: new Date(start.getTime() - t.default_prep_minutes * MIN),
      return_due: new Date(end.getTime() + t.default_return_minutes * MIN),
    };
  }

  return (
    <>
      <PageHeader title="New event" subtitle="Save the details, then build the kit list." />
      <div className="grid gap-5">
        {templates.length > 0 && (
          <Panel title="Start from a template (optional)">
            <form className="flex flex-wrap gap-2 items-end">
              <div className="field"><label htmlFor="template">Event template</label>
                <select id="template" name="template" defaultValue={templateId ?? ""} className="input">
                  <option value="">No template</option>{templates.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
                </select></div>
              <button className="btn btn-secondary">Use template</button>
            </form>
            {t && <p className="text-sm text-muted mt-2">
              The {t.name} kit list will be copied into the event when you save. Times below are suggested from the template; change them as needed. <Link href={`/kits/templates/${t.id}`} className="underline">View template</Link></p>}
          </Panel>
        )}
        <Panel>
          <ActionForm key={templateId ?? "none"} action={createEventAction} submitLabel={t ? `Create event with ${t.name} kit list` : "Create event and build kit list"}>
            {t && <input type="hidden" name="templateId" value={t.id} />}
            <EventFields sites={sites} v={v} />
          </ActionForm>
        </Panel>
      </div>
    </>
  );
}
