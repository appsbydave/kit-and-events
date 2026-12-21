import { Field } from "@/components/ActionForm";
import { LOCATION_TYPES, LOCATION_TYPE_LABEL, type LocationRow } from "@/server/services/locations";

export function LocationFields({
  locations,
  value,
}: {
  locations: LocationRow[];
  value?: Partial<{ name: string; type: string; parentId: string | null; code: string | null; description: string | null; accessInstructions: string | null; sortOrder: number }>;
}) {
  return (
    <div className="grid gap-3 sm:grid-cols-2">
      <Field label="Name" name="name">
        <input id="name" name="name" required className="input" defaultValue={value?.name} />
      </Field>
      <Field label="Type" name="type">
        <select id="type" name="type" className="input" defaultValue={value?.type ?? "room"}>
          {LOCATION_TYPES.map((t) => (
            <option key={t} value={t}>{LOCATION_TYPE_LABEL[t]}</option>
          ))}
        </select>
      </Field>
      <Field label="Inside" name="parentId" hint="Leave as “Top level” only for a site.">
        <select id="parentId" name="parentId" className="input" defaultValue={value?.parentId ?? ""}>
          <option value="">Top level (site)</option>
          {locations.map((l) => (
            <option key={l.id} value={l.id}>{l.crumb}</option>
          ))}
        </select>
      </Field>
      <Field label="Code (optional)" name="code" hint="Short label, e.g. BAL-AV-A2">
        <input id="code" name="code" className="input" defaultValue={value?.code ?? ""} />
      </Field>
      <Field label="Sort order" name="sortOrder" hint="Lower numbers come first on pick routes.">
        <input id="sortOrder" name="sortOrder" type="number" className="input" defaultValue={value?.sortOrder ?? 0} />
      </Field>
      <Field label="Access instructions" name="accessInstructions">
        <input id="accessInstructions" name="accessInstructions" className="input" defaultValue={value?.accessInstructions ?? ""} />
      </Field>
      <div className="sm:col-span-2">
        <Field label="Description" name="description">
          <textarea id="description" name="description" rows={2} className="input" defaultValue={value?.description ?? ""} />
        </Field>
      </div>
    </div>
  );
}
