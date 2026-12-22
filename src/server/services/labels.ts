/** Text and short links for labels printed on a small label printer. */
import { sql as rootSql } from "@/server/db";
import { DomainError } from "@/server/errors";
import type { Actor } from "./inventory";

export type LabelKind = "product" | "asset" | "location";
export interface LabelTarget { kind: LabelKind; id: string }
export interface LabelContent { title: string; sub: string; url: string }

const COLUMN = { product: "product_id", asset: "asset_id", location: "location_id" } as const;

/** "Radio mic receiver (Sennheiser ew100 G3)" → name on top, make and model underneath. */
export function splitName(name: string, fallback = ""): { title: string; sub: string } {
  const m = /^(.+?)\s*\(([^()]+)\)\s*$/.exec(name);
  return m ? { title: m[1], sub: m[2] } : { title: name, sub: fallback };
}

/**
 * Upper case on purpose: a QR code stores capitals, digits and :/. far more
 * compactly, which is what lets it fit on a 12 mm label.
 */
export const shortLabelUrl = (origin: string, n: number) => `${origin.replace(/\/$/, "").toUpperCase()}/S/${n}`;

/** Contents of each label, in the order asked for. Gives out a short number to anything that has none yet. */
export async function prepareLabels(actor: Actor, targets: LabelTarget[], origin: string, sql = rootSql): Promise<LabelContent[]> {
  const text = new Map<string, { title: string; sub: string }>();
  const numbers = new Map<string, number>();
  for (const kind of ["product", "asset", "location"] as const) {
    const ids = [...new Set(targets.filter((t) => t.kind === kind).map((t) => t.id))];
    if (!ids.length) continue;
    const org = actor.organisationId;
    if (kind === "product")
      for (const r of await sql`SELECT id, name, code FROM products WHERE organisation_id = ${org} AND id = ANY(${ids}::uuid[])`)
        text.set(r.id, splitName(r.name, r.code));
    else if (kind === "asset")
      for (const r of await sql`SELECT x.id, x.asset_code, p.name FROM assets x JOIN products p ON p.id = x.product_id
                                WHERE x.organisation_id = ${org} AND x.id = ANY(${ids}::uuid[])`)
        text.set(r.id, { title: r.asset_code, sub: splitName(r.name).title });
    else
      for (const r of await sql`SELECT l.id, l.name, location_breadcrumb(l.parent_id) AS parent FROM locations l
                                WHERE l.organisation_id = ${org} AND l.id = ANY(${ids}::uuid[])`)
        text.set(r.id, { title: r.name, sub: r.parent ?? "" });
    if (ids.some((id) => !text.has(id))) throw new DomainError("One of those labels is for something that no longer exists.", "not_found");

    const col = sql(COLUMN[kind]);
    // Insert only what is missing, so reprinting doesn't use up numbers. Order follows the request.
    await sql`INSERT INTO label_links (organisation_id, ${col}, created_by)
              SELECT ${org}, t.id, ${actor.id} FROM unnest(${ids}::uuid[]) WITH ORDINALITY AS t(id, o)
              WHERE NOT EXISTS (SELECT 1 FROM label_links k WHERE k.${col} = t.id) ORDER BY t.o
              ON CONFLICT DO NOTHING`;
    for (const r of await sql`SELECT n, ${col} AS id FROM label_links WHERE ${col} = ANY(${ids}::uuid[])`) numbers.set(r.id, r.n);
  }
  return targets.map((t) => ({ ...text.get(t.id)!, url: shortLabelUrl(origin, numbers.get(t.id)!) }));
}
