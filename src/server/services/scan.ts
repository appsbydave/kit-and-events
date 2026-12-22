/**
 * Resolve a scanned or typed code to what it identifies. Read-only.
 * Labels encode a URL like https://<app>/scan?c=<code> so a phone's own camera
 * opens the app; a handheld scanner types the same text. Access still needs a
 * signed-in user with the right permissions: a code grants nothing.
 */
import { sql as rootSql } from "@/server/db";
import type { Actor } from "./inventory";

export type ScanResult =
  | { type: "asset"; code: string; assetId: string; assetCode: string; productId: string; productName: string; state: string; condition: string;
      homeId: string; home: string; currentId: string | null; current: string | null; eventId: string | null; eventName: string | null;
      allocationId: string | null; awaitingPutAway: boolean }
  | { type: "location"; code: string; locationId: string; crumb: string; locationType: string }
  | { type: "product"; code: string; productId: string; productName: string; trackingType: string }
  | { type: "unknown"; code: string };

/** Pull the code out of a label URL (…/scan?c=CODE, or the short …/S/123) or a raw scanner string. */
export function extractCode(raw: string): string {
  const s = raw.trim();
  try {
    if (/^https?:\/\//i.test(s)) {
      const c = new URL(s).searchParams.get("c");
      if (c) return c.trim();
      const short = /^\/s\/(\d+)\/?$/i.exec(new URL(s).pathname);
      if (short) return `S:${short[1]}`;
    }
  } catch { /* not a URL */ }
  return s;
}

export async function resolveCode(actor: Actor, raw: string, sql = rootSql): Promise<ScanResult> {
  const code = extractCode(raw);
  if (!code) return { type: "unknown", code };
  const short = /^S:(\d{1,9})$/i.exec(code);
  if (short) {
    const [k] = await sql`SELECT k.location_id, x.asset_code, p.id AS product_id, p.name, p.code, p.tracking_type FROM label_links k
                          LEFT JOIN assets x ON x.id = k.asset_id LEFT JOIN products p ON p.id = k.product_id
                          WHERE k.n = ${Number(short[1])} AND k.organisation_id = ${actor.organisationId}`;
    if (!k) return { type: "unknown", code };
    // Equipment is looked up here, not by its code: an asset tag could be the same text.
    if (k.product_id) return { type: "product", code: k.code, productId: k.product_id, productName: k.name, trackingType: k.tracking_type };
    return resolveCode(actor, k.location_id ? `LOC:${k.location_id}` : k.asset_code, sql);
  }
  const loc = /^LOC:(.+)$/i.exec(code);
  if (loc) {
    const [l] = await sql`SELECT id, type, location_breadcrumb(id) AS crumb FROM locations
                          WHERE organisation_id = ${actor.organisationId} AND (id::text = ${loc[1]} OR lower(code) = lower(${loc[1]}))`;
    return l ? { type: "location", code, locationId: l.id, crumb: l.crumb, locationType: l.type } : { type: "unknown", code };
  }
  const [a] = await sql`
    SELECT x.id, x.asset_code, x.product_id, p.name, x.state, x.condition, x.home_location_id, location_breadcrumb(x.home_location_id) AS home,
      x.current_location_id, location_breadcrumb(x.current_location_id) AS cur, x.custody_event_id, e.name AS event_name,
      (SELECT al.id FROM allocations al WHERE al.asset_id = x.id AND al.event_id = x.custody_event_id
         AND (al.qty_returned > al.qty_put_away + al.qty_damaged OR al.qty_dispatched > al.qty_returned + al.qty_missing)
       ORDER BY al.created_at DESC LIMIT 1) AS allocation_id
    FROM assets x JOIN products p ON p.id = x.product_id LEFT JOIN events e ON e.id = x.custody_event_id
    WHERE x.organisation_id = ${actor.organisationId} AND x.retired_at IS NULL
      AND (lower(x.asset_code) = lower(${code}) OR x.barcode = ${code} OR x.serial_number = ${code})
    ORDER BY (lower(x.asset_code) = lower(${code})) DESC LIMIT 1`;
  if (a) return {
    type: "asset", code, assetId: a.id, assetCode: a.asset_code, productId: a.product_id, productName: a.name, state: a.state, condition: a.condition,
    homeId: a.home_location_id, home: a.home, currentId: a.current_location_id, current: a.cur, eventId: a.custody_event_id, eventName: a.event_name,
    allocationId: a.allocation_id, awaitingPutAway: a.state === "awaiting_putaway" && !!a.allocation_id,
  };
  const [l] = await sql`SELECT id, type, location_breadcrumb(id) AS crumb FROM locations
                        WHERE organisation_id = ${actor.organisationId} AND lower(code) = lower(${code})`;
  if (l) return { type: "location", code, locationId: l.id, crumb: l.crumb, locationType: l.type };
  const [p] = await sql`SELECT id, name, tracking_type FROM products
                        WHERE organisation_id = ${actor.organisationId} AND (lower(code) = lower(${code}) OR barcode = ${code})`;
  if (p) return { type: "product", code, productId: p.id, productName: p.name, trackingType: p.tracking_type };
  return { type: "unknown", code };
}

/** Text encoded on a label: a link into this app so any phone camera can open it. */
export const labelUrl = (origin: string, code: string) => `${origin.replace(/\/$/, "")}/scan?c=${encodeURIComponent(code)}`;
export const locationLabelCode = (l: { id: string; code: string | null }) => `LOC:${l.code ?? l.id}`;
