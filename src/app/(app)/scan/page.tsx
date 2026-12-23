import { randomUUID } from "node:crypto";
import Link from "next/link";
import { ActionForm } from "@/components/ActionForm";
import { Badge, PageHeader, Panel, STATE_LABEL } from "@/components/ui";
import { pageUser } from "@/server/auth/page";
import { can } from "@/server/auth/session";
import { sitesOf } from "@/server/auth/site-access";
import { resolveCode, type ScanResult } from "@/server/services/scan";
import { putAwayAction, returnAction } from "../events/ops-actions";
import { CameraScan } from "./CameraScan";

export const metadata = { title: "Scan" };

export default async function ScanPage({ searchParams }: PageProps<"/scan">) {
  const user = await pageUser("catalogue.view");
  const sp = await searchParams;
  const c = typeof sp.c === "string" ? sp.c : "";
  let at = typeof sp.at === "string" && /^[0-9a-f-]{36}$/.test(sp.at) ? sp.at : null;
  const r: ScanResult | null = c ? await resolveCode(user, c) : null;
  const eventSites = r?.type === "asset" && r.eventId ? await sitesOf(user.organisationId, { event: r.eventId }) : [];
  let atCrumb: string | null = null;
  if (r?.type === "location") { at = r.locationId; atCrumb = r.crumb; }
  else if (at) { const l = await resolveCode(user, `LOC:${at}`); atCrumb = l.type === "location" ? l.crumb : null; if (!atCrumb) at = null; }

  return (
    <>
      <PageHeader title="Scan" subtitle="Scan an asset tag, equipment barcode or location label. To put things away, scan the shelf first, then each item." />
      <div className="grid gap-5 lg:grid-cols-[1fr_1fr] items-start">
        <Panel>
          <form action="/scan" className="flex gap-2">
            {at && <input type="hidden" name="at" value={at} />}
            <label htmlFor="c" className="sr-only">Code</label>
            <input id="c" name="c" autoFocus autoComplete="off" placeholder="Scan or type a code, then Enter" className="input" key={c} />
            <button className="btn btn-primary">Look up</button>
          </form>
          <div className="mt-3"><CameraScan at={at} /></div>
          {at && (
            <p className="text-sm mt-3 bg-info-bg rounded p-2">Putting away at <strong>{atCrumb}</strong>. Scan items now. <Link href="/scan" className="underline">Stop</Link></p>
          )}
        </Panel>
        {r && <Result r={r} at={at} atCrumb={atCrumb} canPutAway={can(user, "ops.putaway", eventSites)} canReturn={can(user, "ops.return", eventSites)} />}
      </div>
    </>
  );
}

function Result({ r, at, atCrumb, canPutAway, canReturn }: { r: ScanResult; at: string | null; atCrumb: string | null; canPutAway: boolean; canReturn: boolean }) {
  if (r.type === "unknown")
    return <Panel title="Not recognised"><p role="status" className="text-bad font-medium">✕ No asset, equipment or location has the code “{r.code}”.</p>
      <p className="text-sm text-muted mt-1">Check the label, or search for it in Inventory.</p></Panel>;
  if (r.type === "location")
    return <Panel title="Location"><p role="status" className="text-ok font-medium">✓ {r.crumb}</p>
      <p className="text-sm mt-2">Scan items to put them away here, or <Link href={`/locations/${r.locationId}`} className="underline">see what&apos;s here</Link>.</p></Panel>;
  if (r.type === "product")
    return <Panel title="Equipment"><p role="status" className="text-ok font-medium">✓ <Link href={`/inventory/${r.productId}`} className="underline">{r.productName}</Link></p>
      <p className="text-sm text-muted mt-1">This is an equipment-type barcode{r.trackingType !== "serialised" ? "; quantities are recorded on the event or equipment page" : ""}.</p></Panel>;

  const st = STATE_LABEL[r.state];
  const rightPlace = at === r.homeId;
  return (
    <Panel title={`Asset ${r.assetCode}`}>
      <p role="status" className="font-medium">✓ <Link href={`/inventory/${r.productId}`} className="underline">{r.productName}</Link> <Badge tone={st.tone}>{st.label}</Badge>
        {r.condition !== "good" && <> <Badge tone="bad">{r.condition}</Badge></>}</p>
      <dl className="grid grid-cols-[7rem_1fr] gap-1 text-sm mt-2">
        <dt className="text-muted">Home</dt><dd>{r.home}</dd>
        <dt className="text-muted">Now</dt><dd>{r.current ?? (r.eventName ? `With event: ${r.eventName}` : "—")}{r.current && r.currentId !== r.homeId && r.state === "stored" && <> <Badge tone="warn">Not in home location</Badge></>}</dd>
        {r.eventName && <><dt className="text-muted">Event</dt><dd><Link href={`/events/${r.eventId}?tab=returns`} className="underline">{r.eventName}</Link></dd></>}
      </dl>
      {r.state === "dispatched" && (!canReturn || !r.allocationId || !at) && <p className="text-sm mt-2">It&apos;s out at its event. {canReturn ? "To receive it here, scan where you are (e.g. the goods-in or shelf label) and then this tag again, or use" : "Its return is recorded on"} the event&apos;s <Link href={`/events/${r.eventId}?tab=returns`} className="underline">Returns tab</Link>.</p>}
      {r.state === "dispatched" && canReturn && r.allocationId && at && (
        <div className="mt-3 grid gap-2">
          <p className="text-sm">Receive it back from <strong>{r.eventName}</strong> at <strong>{atCrumb}</strong>{rightPlace ? " (its home: it will be put away)" : ""}.</p>
          <ActionForm action={returnAction} submitLabel="Receive back" className="grid gap-2">
            <input type="hidden" name="eventId" value={r.eventId ?? ""} /><input type="hidden" name="allocationId" value={r.allocationId} />
            <input type="hidden" name="toLocationId" value={at} /><input type="hidden" name="idem" value={randomUUID()} />
            {rightPlace && <input type="hidden" name="putAway" value="on" />}
            <select name="condition" aria-label="Condition" className="input !w-auto"><option value="good">Good</option><option value="damaged">Damaged</option><option value="faulty">Faulty</option><option value="incomplete">Incomplete</option></select>
            <input name="note" placeholder="Note (required if not good)" aria-label="Note" className="input" />
          </ActionForm>
        </div>
      )}
      {r.state === "quarantined" && <p className="text-sm mt-2 text-bad">Out of service: see Issues & Maintenance before using it.</p>}
      {r.awaitingPutAway && canPutAway && at && r.allocationId && (
        <div className="mt-3 grid gap-2">
          {rightPlace
            ? <p className="text-ok font-medium">✓ Right place: this is its home.</p>
            : <p className="text-warn font-medium">▲ This belongs in {r.home}, not {atCrumb}. Putting it here records it as away from home.</p>}
          <ActionForm action={putAwayAction} submitLabel={rightPlace ? "Put away here" : "Put it here anyway"} submitClass={rightPlace ? "btn btn-primary" : "btn btn-secondary"} inline>
            <input type="hidden" name="eventId" value={r.eventId ?? ""} /><input type="hidden" name="allocationId" value={r.allocationId} />
            <input type="hidden" name="toLocationId" value={at} /><input type="hidden" name="idem" value={randomUUID()} />
          </ActionForm>
        </div>
      )}
      {r.awaitingPutAway && !at && <p className="text-sm mt-2">Waiting to be put away. Scan its shelf label first, then this tag.</p>}
      {at && r.state === "stored" && <p className={`text-sm mt-2 ${rightPlace ? "text-ok" : "text-warn"}`}>{rightPlace ? "✓ Already stored in its home." : `▲ Its home is ${r.home}.`}</p>}
    </Panel>
  );
}
