import { ActionForm, Field } from "@/components/ActionForm";
import { Badge, Panel } from "@/components/ui";
import { fmtQty } from "@/lib/format";
import type { CurrentUser } from "@/server/auth/session";
import type { Extra } from "@/server/services/extras";
import { listLocations } from "@/server/services/locations";
import { addExtraAction, removeExtraAction, updateExtraAction } from "../actions";

const STATUS: Record<Exclude<Extra["status"], "needed">, { label: string; tone: "ok" | "info" | "off" | "bad" }> = {
  picked: { label: "Picked", tone: "info" }, sent: { label: "Sent", tone: "info" }, back: { label: "Back", tone: "ok" },
  used: { label: "Used up or left there", tone: "off" }, missing: { label: "Missing", tone: "bad" },
};

function Fields({ id, x }: { id: string; x?: Extra }) {
  return (
    <div className="grid gap-3 sm:grid-cols-[minmax(0,2fr)_6rem_minmax(0,2fr)]">
      <Field label="Item name" name="name" id={`name-${id}`}><input id={`name-${id}`} name="name" required maxLength={200} defaultValue={x?.name} autoComplete="off" className="input" /></Field>
      <Field label="How many" name="quantity" id={`qty-${id}`}><input id={`qty-${id}`} name="quantity" type="number" inputMode="numeric" min="1" step="1" required defaultValue={x?.quantity ?? 1} className="input" /></Field>
      <Field label="Where to collect it" name="place" id={`place-${id}`}><input id={`place-${id}`} name="place" list="extra-places" maxLength={200} defaultValue={x?.place ?? ""} autoComplete="off" className="input" /></Field>
    </div>
  );
}

/** Things this event needs that aren't normal kit. They live on this event only, never in the inventory. */
export async function ExtraItems({ eventId, user, extras, editable }: { eventId: string; user: CurrentUser; extras: Extra[]; editable: boolean }) {
  const places = editable ? await listLocations(user) : [];
  return (
    <Panel title={`One-off items${extras.length ? ` (${extras.length})` : ""}`}>
      {editable && <p className="mb-3 text-sm text-muted">For things that aren&apos;t normal kit, like a box of gospels, benches or flowers. They go on the pick and return lists for this event only.</p>}
      {extras.length > 0 && (
        <ul className={`divide-y divide-line ${editable ? "mb-4 border-y border-line" : "-my-2"}`}>{extras.map((x) => (
          <li key={x.id} className="py-2.5">
            <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
              <div className="min-w-44 flex-1">
                <div className="font-medium">{fmtQty(x.quantity)} × {x.name} {x.status !== "needed" && <Badge tone={STATUS[x.status].tone}>{STATUS[x.status].label}</Badge>}</div>
                <div className="text-xs text-muted">{x.place ?? "No location given"}</div>
              </div>
              {editable && x.status === "needed" && (
                <ActionForm action={removeExtraAction} submitLabel="Remove" pendingLabel="Removing…" inline submitClass="btn btn-secondary !px-3">
                  <input type="hidden" name="eventId" value={eventId} /><input type="hidden" name="extraId" value={x.id} />
                </ActionForm>
              )}
            </div>
            {editable && x.status === "needed" && (
              <details>
                <summary className="flex min-h-11 w-fit cursor-pointer items-center text-sm underline">Change<span className="sr-only"> {x.name}</span></summary>
                <ActionForm keepValues action={updateExtraAction} submitLabel="Save changes" className="pb-2" submitClass="btn btn-secondary">
                  <input type="hidden" name="eventId" value={eventId} /><input type="hidden" name="extraId" value={x.id} />
                  <Fields id={x.id} x={x} />
                </ActionForm>
              </details>
            )}
          </li>
        ))}</ul>
      )}
      {editable && (
        <>
          <ActionForm action={addExtraAction} submitLabel="Add one-off item" pendingLabel="Adding…" resetOnSuccess>
            <input type="hidden" name="eventId" value={eventId} />
            <Fields id="new" />
          </ActionForm>
          <p className="mt-2 text-xs text-muted">Pick one of your locations as you type, or write anywhere else, such as &ldquo;Florist on the High Street&rdquo;.</p>
          <datalist id="extra-places">{places.map((p) => <option key={p.id} value={p.crumb} />)}</datalist>
        </>
      )}
    </Panel>
  );
}
