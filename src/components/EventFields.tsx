import { Field } from "@/components/ActionForm";
import { dateToLondonLocal } from "@/lib/format";

export interface EventValue {
  name?: string; event_type?: string | null; description?: string | null; site_id?: string | null; venue_site_id?: string | null; venue?: string | null;
  department?: string | null; leader_name?: string | null; prep_start?: Date; dispatch_at?: Date | null; start_at?: Date;
  end_at?: Date; return_due?: Date; turnaround_minutes?: number; notes?: string | null; access_instructions?: string | null;
}

const dl = (d?: Date | null) => (d ? dateToLondonLocal(d) : "");

export function EventFields({ sites, v = {} }: { sites: { id: string; name: string }[]; v?: EventValue }) {
  return (
    <div className="grid gap-3 sm:grid-cols-2">
      <Field label="Event name" name="name"><input id="name" name="name" required className="input" defaultValue={v.name} /></Field>
      <Field label="Event type" name="eventType" hint="e.g. Sunday service, Youth group, Outreach"><input id="eventType" name="eventType" className="input" defaultValue={v.event_type ?? ""} /></Field>
      <Field label="Held at" name="venueSiteId" hint="Kit built in there is included automatically.">
        <select id="venueSiteId" name="venueSiteId" className="input" defaultValue={v.venue_site_id ?? ""}>
          <option value="">Somewhere else, or not decided</option>{sites.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
        </select>
      </Field>
      <Field label="Equipment comes from (site)" name="siteId" hint="Reservations are made from this site first.">
        <select id="siteId" name="siteId" className="input" defaultValue={v.site_id ?? ""}>
          <option value="">Any site</option>{sites.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
        </select>
      </Field>
      <Field label="Venue or room name" name="venue"><input id="venue" name="venue" className="input" defaultValue={v.venue ?? ""} /></Field>
      <Field label="Department / ministry" name="department"><input id="department" name="department" className="input" defaultValue={v.department ?? ""} /></Field>
      <Field label="Event leader" name="leaderName"><input id="leaderName" name="leaderName" className="input" defaultValue={v.leader_name ?? ""} /></Field>
      <fieldset className="sm:col-span-2 grid gap-3 sm:grid-cols-3 border border-line rounded-md p-3">
        <legend className="text-sm font-semibold px-1">Equipment timeline (UK time)</legend>
        <Field label="Preparation starts" name="prepStart" hint="Equipment is reserved from here"><input id="prepStart" name="prepStart" type="datetime-local" required className="input" defaultValue={dl(v.prep_start)} /></Field>
        <Field label="Dispatch / collection" name="dispatchAt"><input id="dispatchAt" name="dispatchAt" type="datetime-local" className="input" defaultValue={dl(v.dispatch_at)} /></Field>
        <Field label="Event starts" name="startAt"><input id="startAt" name="startAt" type="datetime-local" required className="input" defaultValue={dl(v.start_at)} /></Field>
        <Field label="Event ends" name="endAt"><input id="endAt" name="endAt" type="datetime-local" required className="input" defaultValue={dl(v.end_at)} /></Field>
        <Field label="Equipment due back" name="returnDue"><input id="returnDue" name="returnDue" type="datetime-local" required className="input" defaultValue={dl(v.return_due)} /></Field>
        <Field label="Turnaround (minutes)" name="turnaroundMinutes" hint="Inspection time after return"><input id="turnaroundMinutes" name="turnaroundMinutes" type="number" min="0" className="input" defaultValue={v.turnaround_minutes ?? 60} /></Field>
      </fieldset>
      <Field label="Venue access instructions" name="accessInstructions"><textarea id="accessInstructions" name="accessInstructions" rows={2} className="input" defaultValue={v.access_instructions ?? ""} /></Field>
      <Field label="Notes" name="notes"><textarea id="notes" name="notes" rows={2} className="input" defaultValue={v.notes ?? ""} /></Field>
    </div>
  );
}
