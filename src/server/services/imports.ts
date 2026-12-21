/**
 * CSV import: locations, equipment (catalogue), individual assets and quantity stock.
 *
 * Two steps. `previewImport` parses, maps columns and validates every row
 * against the database without changing anything. `applyImport` validates
 * again (the data may have changed) and applies only the rows that are valid,
 * one at a time, in file order, each through the normal audited services, so
 * opening balances are ordinary 'intake' movements with history.
 * Existing records are never overwritten unless the person chose "create or
 * update" for equipment, and distinct equipment is never merged.
 */
import { parseCsv } from "@/lib/csv";
import { sql as rootSql } from "@/server/db";
import { DomainError, isDomainError, translatePgError } from "@/server/errors";
import { createCategory, createProduct, updateProduct } from "./catalogue";
import { intakeAsset, intakeBulk, type Actor } from "./inventory";
import { createLocation, LOCATION_TYPE_LABEL, LOCATION_TYPES } from "./locations";
import { audit } from "./reservations";

export const IMPORT_KINDS = ["locations", "products", "assets", "stock"] as const;
export type ImportKind = (typeof IMPORT_KINDS)[number];
export type ImportMode = "create" | "create_or_update";

interface FieldDef { key: string; label: string; required: boolean; aliases: string[]; example: string; hint?: string }

export const IMPORT_FIELDS: Record<ImportKind, FieldDef[]> = {
  locations: [
    { key: "path", label: "Location path", required: true, aliases: ["location", "path", "full path"], example: "Ministry Centre > Pentland Cupboard", hint: "Site first, each level separated by >" },
    { key: "type", label: "Type", required: true, aliases: ["location type", "kind"], example: "cupboard", hint: LOCATION_TYPES.join(", ") },
    { key: "code", label: "Code", required: false, aliases: ["location code", "short code"], example: "MC-PC" },
    { key: "description", label: "Description", required: false, aliases: ["notes"], example: "" },
  ],
  products: [
    { key: "code", label: "Inventory code", required: true, aliases: ["code", "sku", "item code", "product code"], example: "MIC-SM58" },
    { key: "name", label: "Name", required: true, aliases: ["item", "equipment", "description", "product", "item name"], example: "Shure SM58 microphone" },
    { key: "tracking_type", label: "Tracking", required: true, aliases: ["tracking", "type"], example: "bulk", hint: "serialised (each has a tag), bulk (counted) or consumable (used up)" },
    { key: "category", label: "Category", required: false, aliases: ["group"], example: "Microphones" },
    { key: "unit", label: "Unit", required: false, aliases: ["units", "uom"], example: "each" },
    { key: "allows_decimal", label: "Part quantities", required: false, aliases: ["decimal", "allows decimal"], example: "no", hint: "yes for things like metres of tape" },
    { key: "manufacturer", label: "Manufacturer", required: false, aliases: ["make", "brand"], example: "Shure" },
    { key: "model", label: "Model", required: false, aliases: [], example: "SM58" },
    { key: "handling_instructions", label: "Handling", required: false, aliases: ["handling instructions"], example: "" },
    { key: "notes", label: "Notes", required: false, aliases: [], example: "" },
  ],
  assets: [
    { key: "product_code", label: "Equipment code", required: true, aliases: ["product code", "code", "inventory code"], example: "SPK-12" },
    { key: "asset_code", label: "Asset tag", required: true, aliases: ["asset tag", "tag", "asset", "asset code"], example: "SPK-01" },
    { key: "home_location", label: "Home location", required: true, aliases: ["home", "location", "home location path"], example: "Ministry Centre > Pentland Cupboard" },
    { key: "serial_number", label: "Serial number", required: false, aliases: ["serial", "s/n"], example: "" },
    { key: "barcode", label: "Barcode", required: false, aliases: ["qr", "barcode / qr"], example: "" },
    { key: "purchase_date", label: "Purchase date", required: false, aliases: ["purchased", "date purchased"], example: "01/09/2024", hint: "DD/MM/YYYY" },
    { key: "notes", label: "Notes", required: false, aliases: [], example: "" },
  ],
  stock: [
    { key: "product_code", label: "Equipment code", required: true, aliases: ["product code", "code", "inventory code"], example: "CAB-XLR10" },
    { key: "home_location", label: "Home location", required: true, aliases: ["home", "location"], example: "Ministry Centre > Pentland Cupboard" },
    { key: "quantity", label: "Quantity", required: true, aliases: ["qty", "count", "number"], example: "12" },
    { key: "reason", label: "Reason", required: false, aliases: ["note", "notes"], example: "Opening balance" },
  ],
};

export const IMPORT_LABELS: Record<ImportKind, string> = {
  locations: "Locations", products: "Equipment (catalogue)", assets: "Individual assets", stock: "Quantity stock (opening balances)",
};

export function templateCsvRows(kind: ImportKind) {
  const f = IMPORT_FIELDS[kind];
  return { headers: f.map((x) => x.key), example: f.map((x) => x.example) };
}

const norm = (s: string) => s.trim().toLowerCase().replace(/[_\s]+/g, " ");
/** Location path: accepts ">", "→" or "›" between levels; case and spacing are ignored. */
export const normPath = (s: string) => s.split(/\s*(?:>|→|›)\s*/).map((p) => p.trim().toLowerCase()).filter(Boolean).join(" > ");

export function autoMap(kind: ImportKind, headers: string[]): Record<string, number | null> {
  const map: Record<string, number | null> = {};
  for (const f of IMPORT_FIELDS[kind]) {
    const names = [f.key, f.label, ...f.aliases].map(norm);
    const i = headers.findIndex((h) => names.includes(norm(h)));
    map[f.key] = i >= 0 ? i : null;
  }
  return map;
}

export type RowStatus = "create" | "update" | "skip" | "error";
export interface PreviewRow { line: number; values: Record<string, string>; status: RowStatus; messages: string[] }
export interface Preview {
  kind: ImportKind; mode: ImportMode; headers: string[]; mapping: Record<string, number | null>;
  rows: PreviewRow[]; counts: Record<RowStatus, number>; missingRequired: string[];
}

const MAX_ROWS = 5000;
const YES = ["yes", "y", "true", "1"];
const NO = ["no", "n", "false", "0", ""];

function ukDate(s: string): string | null {
  const m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(s.trim());
  if (m) {
    const [d, mo, y] = [Number(m[1]), Number(m[2]), Number(m[3])];
    const dt = new Date(Date.UTC(y, mo - 1, d));
    return dt.getUTCDate() === d && dt.getUTCMonth() === mo - 1 ? dt.toISOString().slice(0, 10) : null;
  }
  return /^\d{4}-\d{2}-\d{2}$/.test(s.trim()) && !Number.isNaN(Date.parse(s.trim())) ? s.trim() : null;
}

function locationType(s: string): (typeof LOCATION_TYPES)[number] | null {
  const v = norm(s);
  return LOCATION_TYPES.find((t) => norm(t) === v || norm(LOCATION_TYPE_LABEL[t]) === v) ?? null;
}

/** Everything validation needs from the database, loaded once. */
async function loadContext(actor: Actor, sql: typeof rootSql) {
  const [locs, products, assets, cats, balances] = await Promise.all([
    sql<{ id: string; crumb: string; type: string; code: string | null; is_archived: boolean }[]>`
      SELECT id, location_breadcrumb(id) AS crumb, type, code, is_archived FROM locations WHERE organisation_id = ${actor.organisationId}`,
    sql<{ id: string; code: string; name: string; tracking_type: string; allows_decimal: boolean; version: number }[]>`
      SELECT id, code, name, tracking_type, allows_decimal, version FROM products WHERE organisation_id = ${actor.organisationId}`,
    sql<{ asset_code: string; barcode: string | null }[]>`SELECT asset_code, barcode FROM assets WHERE organisation_id = ${actor.organisationId}`,
    sql<{ id: string; name: string }[]>`SELECT id, name FROM categories WHERE organisation_id = ${actor.organisationId}`,
    sql<{ product_id: string; home_location_id: string; q: number }[]>`
      SELECT product_id, home_location_id, sum(quantity)::float8 AS q FROM stock_balances WHERE organisation_id = ${actor.organisationId} GROUP BY 1, 2`,
  ]);
  return {
    locByPath: new Map(locs.map((l) => [normPath(l.crumb), l])),
    locCodes: new Set(locs.filter((l) => l.code).map((l) => l.code!.toLowerCase())),
    productByCode: new Map(products.map((p) => [p.code.toLowerCase(), p])),
    productNames: new Map(products.map((p) => [p.name.toLowerCase(), p.code])),
    assetCodes: new Set(assets.map((a) => a.asset_code.toLowerCase())),
    assetBarcodes: new Set(assets.filter((a) => a.barcode).map((a) => a.barcode!)),
    catByName: new Map(cats.map((c) => [c.name.toLowerCase(), c.id])),
    stock: new Map(balances.map((b) => [`${b.product_id}|${b.home_location_id}`, Number(b.q)])),
  };
}
type Ctx = Awaited<ReturnType<typeof loadContext>>;

function validateRows(kind: ImportKind, mode: ImportMode, rows: Record<string, string>[], ctx: Ctx): Omit<PreviewRow, "line">[] {
  const seen = new Set<string>();
  const newPaths = new Set<string>();
  return rows.map((v) => {
    const errors: string[] = [];
    const notes: string[] = [];
    let status: RowStatus = "create";
    for (const f of IMPORT_FIELDS[kind]) if (f.required && !v[f.key]?.trim()) errors.push(`${f.label} is empty`);
    const locId = (p: string) => {
      const l = ctx.locByPath.get(normPath(p));
      if (!l) { errors.push(`Location "${p}" not found. Import locations first, or check the spelling.`); return null; }
      if (l.is_archived) errors.push(`Location "${p}" is archived`);
      return l.id;
    };

    if (kind === "locations" && v.path) {
      const path = normPath(v.path);
      const parts = path.split(" > ");
      const type = locationType(v.type ?? "");
      if (v.type && !type) errors.push(`Unknown type "${v.type}"`);
      if (seen.has(path)) errors.push("Same location appears twice in this file");
      seen.add(path);
      if (ctx.locByPath.has(path)) { status = "skip"; notes.push("Already exists (left unchanged)"); }
      else {
        if (type === "site" && parts.length > 1) errors.push("A site must be the top level (no > in its path)");
        if (type && type !== "site" && parts.length === 1) errors.push("Only sites can be top level: include the site in the path");
        const parent = parts.slice(0, -1).join(" > ");
        if (parts.length > 1 && !ctx.locByPath.has(parent) && !newPaths.has(parent)) errors.push(`Parent "${parent}" doesn't exist and isn't earlier in this file`);
        if (v.code && ctx.locCodes.has(v.code.toLowerCase())) errors.push(`Code "${v.code}" is already used`);
        newPaths.add(path);
      }
    }

    if (kind === "products" && v.code) {
      const code = v.code.trim().toLowerCase();
      const existing = ctx.productByCode.get(code);
      const tracking = norm(v.tracking_type ?? "").replace("serialized", "serialised");
      if (v.tracking_type && !["serialised", "bulk", "consumable"].includes(tracking)) errors.push(`Tracking must be serialised, bulk or consumable (not "${v.tracking_type}")`);
      const dec = norm(v.allows_decimal ?? "");
      if (!YES.includes(dec) && !NO.includes(dec)) errors.push(`Part quantities must be yes or no (not "${v.allows_decimal}")`);
      if (tracking === "serialised" && YES.includes(dec)) errors.push("Individually tracked items are whole units");
      if (seen.has(code)) errors.push("Same code appears twice in this file");
      seen.add(code);
      if (existing) {
        if (mode === "create") errors.push(`Code ${v.code} already exists. Choose "create or update" to update it.`);
        else if (existing.tracking_type !== tracking) errors.push(`Code ${v.code} exists as ${existing.tracking_type}; tracking type can't be changed by import`);
        else { status = "update"; notes.push(`Updates ${existing.name}`); }
      } else if (v.name && ctx.productNames.has(v.name.trim().toLowerCase())) {
        notes.push(`Another item (${ctx.productNames.get(v.name.trim().toLowerCase())}) has the same name; this will be a separate item`);
      }
      if (v.category && !ctx.catByName.has(v.category.trim().toLowerCase())) notes.push(`New category "${v.category.trim()}" will be created`);
    }

    if (kind === "assets" && v.asset_code) {
      const p = v.product_code ? ctx.productByCode.get(v.product_code.trim().toLowerCase()) : null;
      if (v.product_code && !p) errors.push(`Equipment code ${v.product_code} not found`);
      else if (p && p.tracking_type !== "serialised") errors.push(`${p.name} is counted in quantity, not by asset tag. Use a stock import.`);
      const tag = v.asset_code.trim().toLowerCase();
      if (ctx.assetCodes.has(tag)) errors.push(`Asset tag ${v.asset_code} already exists (not changed)`);
      if (seen.has(tag)) errors.push("Same asset tag appears twice in this file");
      seen.add(tag);
      if (v.barcode && (ctx.assetBarcodes.has(v.barcode.trim()) || seen.has("bc:" + v.barcode.trim()))) errors.push(`Barcode ${v.barcode} is already used`);
      if (v.barcode) seen.add("bc:" + v.barcode.trim());
      if (v.home_location) locId(v.home_location);
      if (v.purchase_date && !ukDate(v.purchase_date)) errors.push(`Purchase date "${v.purchase_date}" isn't a valid DD/MM/YYYY date`);
    }

    if (kind === "stock" && v.product_code) {
      const p = ctx.productByCode.get(v.product_code.trim().toLowerCase());
      if (!p) errors.push(`Equipment code ${v.product_code} not found`);
      else if (p.tracking_type === "serialised") errors.push(`${p.name} is tracked by asset tag. Use an asset import.`);
      const qty = Number(v.quantity);
      if (v.quantity && (!Number.isFinite(qty) || qty <= 0)) errors.push(`Quantity "${v.quantity}" must be a number above zero`);
      else if (p && !p.allows_decimal && !Number.isInteger(qty)) errors.push(`${p.name} is counted in whole units`);
      const loc = v.home_location ? locId(v.home_location) : null;
      if (p && loc) {
        const key = `${p.id}|${loc}`;
        if (seen.has(key)) errors.push("Same equipment and location appear twice in this file");
        seen.add(key);
        const have = ctx.stock.get(key);
        if (have) notes.push(`Adds to the ${have} already recorded there`);
      }
    }

    return { values: v, status: errors.length ? "error" : status, messages: [...errors, ...notes] };
  });
}

export function readCsv(kind: ImportKind, text: string, mapping?: Record<string, number | null>) {
  const all = parseCsv(text);
  if (all.length < 2) throw new DomainError("The file has no data rows. Keep the heading row and add one row per record.");
  if (all.length - 1 > MAX_ROWS) throw new DomainError(`Too many rows (${all.length - 1}). Split the file into parts of up to ${MAX_ROWS}.`);
  const headers = all[0].map((h) => h.trim());
  const map = mapping ?? autoMap(kind, headers);
  const rows = all.slice(1).map((r) => {
    const v: Record<string, string> = {};
    for (const f of IMPORT_FIELDS[kind]) { const i = map[f.key]; v[f.key] = i === null || i === undefined ? "" : (r[i] ?? "").trim(); }
    return v;
  });
  const missingRequired = IMPORT_FIELDS[kind].filter((f) => f.required && (map[f.key] === null || map[f.key] === undefined)).map((f) => f.label);
  return { headers, map, rows, missingRequired };
}

export async function previewImport(actor: Actor, input: { kind: ImportKind; mode: ImportMode; csv: string; mapping?: Record<string, number | null> }, sql = rootSql): Promise<Preview> {
  if (!IMPORT_KINDS.includes(input.kind)) throw new DomainError("Choose what you are importing.");
  const { headers, map, rows, missingRequired } = readCsv(input.kind, input.csv, input.mapping);
  const ctx = await loadContext(actor, sql);
  const checked = missingRequired.length
    ? rows.map((v) => ({ values: v, status: "error" as const, messages: [`Choose a column for: ${missingRequired.join(", ")}`] }))
    : validateRows(input.kind, input.mode, rows, ctx);
  const out = checked.map((r, i) => ({ ...r, line: i + 2 }));
  const counts = { create: 0, update: 0, skip: 0, error: 0 };
  for (const r of out) counts[r.status]++;
  return { kind: input.kind, mode: input.mode, headers, mapping: map, rows: out, counts, missingRequired };
}

export interface ImportResult { created: number; updated: number; skipped: number; failed: { line: number; message: string }[] }

/**
 * Apply the valid rows. Rows with errors are never applied. If `onlyIfNoErrors`
 * is set and any row has an error, nothing is applied.
 */
export async function applyImport(
  actor: Actor,
  input: { kind: ImportKind; mode: ImportMode; csv: string; mapping?: Record<string, number | null>; onlyIfNoErrors: boolean },
  sql = rootSql,
): Promise<ImportResult> {
  const preview = await previewImport(actor, input, sql);
  if (preview.missingRequired.length) throw new DomainError(`Choose a column for: ${preview.missingRequired.join(", ")}`);
  if (input.onlyIfNoErrors && preview.counts.error) throw new DomainError(`${preview.counts.error} row(s) have errors, so nothing was imported. Fix them or tick "import the valid rows and skip the rest".`);
  const result: ImportResult = { created: 0, updated: 0, skipped: preview.counts.skip, failed: preview.rows.filter((r) => r.status === "error").map((r) => ({ line: r.line, message: r.messages[0] })) };
  const ctx = await loadContext(actor, sql);

  for (const r of preview.rows) {
    if (r.status !== "create" && r.status !== "update") continue;
    const v = r.values;
    try {
      if (input.kind === "locations") {
        const parts = normPath(v.path).split(" > ");
        const parent = parts.length > 1 ? ctx.locByPath.get(parts.slice(0, -1).join(" > ")) : null;
        const name = v.path.split(/\s*(?:>|→|›)\s*/).filter(Boolean).at(-1)!.trim();
        const id = await createLocation(actor, { name, type: locationType(v.type), parentId: parent?.id ?? null, code: v.code || null, description: v.description || null, accessInstructions: null }, sql);
        ctx.locByPath.set(normPath(v.path), { id, crumb: v.path, type: v.type, code: v.code || null, is_archived: false });
      } else if (input.kind === "products") {
        let categoryId: string | null = null;
        if (v.category) {
          const key = v.category.trim().toLowerCase();
          categoryId = ctx.catByName.get(key) ?? await createCategory(actor, { name: v.category.trim(), parentId: null }, sql);
          ctx.catByName.set(key, categoryId);
        }
        const tracking = norm(v.tracking_type).replace("serialized", "serialised");
        const data = {
          name: v.name, code: v.code, trackingType: tracking, categoryId, unit: v.unit || "each", allowsDecimal: YES.includes(norm(v.allows_decimal ?? "")),
          barcode: null, description: null, manufacturer: v.manufacturer || null, model: v.model || null, specifications: null,
          handlingInstructions: v.handling_instructions || null, minStock: null, replacementValue: null, maintenanceIntervalDays: null, tags: [], notes: v.notes || null,
        };
        const existing = ctx.productByCode.get(v.code.trim().toLowerCase());
        if (r.status === "update" && existing) {
          // Only fill what the file provides; keep other details as they are.
          const [cur] = await sql`SELECT * FROM products WHERE id = ${existing.id}`;
          await updateProduct(actor, existing.id, cur.version, {
            ...data, categoryId: categoryId ?? cur.category_id, barcode: cur.barcode, description: cur.description, specifications: cur.specifications,
            manufacturer: data.manufacturer ?? cur.manufacturer, model: data.model ?? cur.model, handlingInstructions: data.handlingInstructions ?? cur.handling_instructions,
            minStock: cur.min_stock === null ? null : Number(cur.min_stock), replacementValue: cur.replacement_value === null ? null : Number(cur.replacement_value),
            maintenanceIntervalDays: cur.maintenance_interval_days, tags: cur.tags ?? [], notes: data.notes ?? cur.notes, unit: v.unit || cur.unit,
          }, sql);
          result.updated++;
          continue;
        }
        await createProduct(actor, data, sql);
      } else if (input.kind === "assets") {
        const p = ctx.productByCode.get(v.product_code.trim().toLowerCase())!;
        await intakeAsset(actor, {
          productId: p.id, assetCode: v.asset_code, homeLocationId: ctx.locByPath.get(normPath(v.home_location))!.id, serialNumber: v.serial_number || null,
          barcode: v.barcode || null, purchaseDate: v.purchase_date ? ukDate(v.purchase_date) : null, notes: v.notes || null, reason: "Imported (opening balance)",
        }, sql);
      } else {
        const p = ctx.productByCode.get(v.product_code.trim().toLowerCase())!;
        await intakeBulk(actor, { productId: p.id, homeLocationId: ctx.locByPath.get(normPath(v.home_location))!.id, quantity: Number(v.quantity), reason: v.reason || "Imported (opening balance)" }, sql);
      }
      result.created++;
    } catch (raw) {
      const e = translatePgError(raw);
      result.failed.push({ line: r.line, message: isDomainError(e) ? e.message : "Could not be saved" });
      if (!isDomainError(e)) console.error(raw);
    }
  }
  await audit(sql, actor, "import", null, `import.${input.kind}`,
    `Imported ${IMPORT_LABELS[input.kind]}: ${result.created} created, ${result.updated} updated, ${result.skipped} skipped, ${result.failed.length} not imported`, result);
  return result;
}
