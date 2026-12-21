/**
 * Stocktakes.
 *
 *   start (snapshot expected stock on the shelves) → count → submit → reconcile
 *
 * Counting never changes stock. Reconciling a discrepancy needs
 * `stocktake.reconcile`, a note, and writes ordinary audited movements:
 * a 'correction' for bulk stock, or 'mark_missing' plus an issue for an asset
 * that wasn't found. If stock moved after the count started, that line must be
 * recounted rather than corrected blindly.
 */
import { sql as rootSql } from "@/server/db";
import { DomainError } from "@/server/errors";
import { round3 } from "./availability-core";
import { inTransaction, lockAsset, moveAsset, moveBulk, type Actor, type Tx } from "./inventory";
import { createIssueTx } from "./issues";
import { audit } from "./reservations";

const n = (v: unknown) => Number(v);

/** Location ids in the subtree rooted at `locationId`. */
const subtree = (tx: Tx | typeof rootSql, locationId: string) => tx`
  WITH RECURSIVE t AS (SELECT id FROM locations WHERE id = ${locationId} UNION ALL SELECT l.id FROM locations l JOIN t ON l.parent_id = t.id)
  SELECT id FROM t`;

export async function startStocktake(actor: Actor, input: { locationId: string; categoryId?: string | null; notes?: string | null }, sql = rootSql) {
  return inTransaction(async (tx) => {
    const [l] = await tx`SELECT name, is_archived FROM locations WHERE id = ${input.locationId} AND organisation_id = ${actor.organisationId}`;
    if (!l) throw new DomainError("Location not found.", "not_found");
    const [open] = await tx`SELECT reference FROM stocktakes WHERE organisation_id = ${actor.organisationId} AND location_id = ${input.locationId} AND status IN ('counting', 'submitted')`;
    if (open) throw new DomainError(`${open.reference} is already open for ${l.name}. Finish or cancel it first.`, "conflict");
    const ids = (await subtree(tx, input.locationId)).map((r) => r.id);
    const cat = input.categoryId ?? null;
    const [{ n: seq }] = await tx<{ n: string }[]>`SELECT nextval('stocktake_reference_seq')::text AS n`;
    const reference = `ST-${seq.padStart(5, "0")}`;
    const [s] = await tx<{ id: string }[]>`
      INSERT INTO stocktakes (organisation_id, reference, location_id, category_id, notes, started_by)
      VALUES (${actor.organisationId}, ${reference}, ${input.locationId}, ${cat}, ${input.notes ?? null}, ${actor.id}) RETURNING id`;
    // Expected = what is stored on these shelves now (bulk by pool and place; each asset).
    await tx`
      INSERT INTO stocktake_lines (stocktake_id, product_id, asset_id, home_location_id, location_id, expected)
      SELECT ${s.id}::uuid, b.product_id, NULL::uuid, b.home_location_id, b.current_location_id, b.quantity
      FROM stock_balances b JOIN products p ON p.id = b.product_id
      WHERE b.organisation_id = ${actor.organisationId} AND b.state = 'stored' AND b.custody_event_id IS NULL AND b.quantity > 0
        AND b.current_location_id = ANY(${ids}) AND (${cat}::uuid IS NULL OR p.category_id = ${cat}::uuid)
      UNION ALL
      SELECT ${s.id}::uuid, x.product_id, x.id, x.home_location_id, x.current_location_id, 1
      FROM assets x JOIN products p ON p.id = x.product_id
      WHERE x.organisation_id = ${actor.organisationId} AND x.retired_at IS NULL AND x.state = 'stored'
        AND x.current_location_id = ANY(${ids}) AND (${cat}::uuid IS NULL OR p.category_id = ${cat}::uuid)`;
    await audit(tx, actor, "stocktake", s.id, "stocktake.start", `${reference} started for ${l.name}`);
    return { id: s.id, reference };
  }, sql);
}

async function lockStocktake(tx: Tx, actor: Actor, id: string, statuses: string[]) {
  const [s] = await tx<{ id: string; reference: string; status: string; location_id: string }[]>`
    SELECT id, reference, status, location_id FROM stocktakes WHERE id = ${id} AND organisation_id = ${actor.organisationId} FOR UPDATE`;
  if (!s) throw new DomainError("Stocktake not found.", "not_found");
  if (!statuses.includes(s.status)) throw new DomainError(`${s.reference} is ${s.status}, so that isn't possible.`, "conflict");
  return s;
}

/** Record counts. `counts` maps line id → counted quantity (assets: 1 found, 0 not found). */
export async function recordCounts(actor: Actor, input: { stocktakeId: string; counts: Record<string, number>; notes?: Record<string, string> }, sql = rootSql) {
  return inTransaction(async (tx) => {
    await lockStocktake(tx, actor, input.stocktakeId, ["counting"]);
    let changed = 0;
    for (const [lineId, value] of Object.entries(input.counts)) {
      if (!Number.isFinite(value) || value < 0) throw new DomainError("Counts must be zero or more.");
      const [l] = await tx<{ asset_id: string | null; allows_decimal: boolean; name: string }[]>`
        SELECT l.asset_id, p.allows_decimal, p.name FROM stocktake_lines l JOIN products p ON p.id = l.product_id
        WHERE l.id = ${lineId} AND l.stocktake_id = ${input.stocktakeId}`;
      if (!l) throw new DomainError("That line isn't part of this stocktake.");
      if (l.asset_id && value !== 0 && value !== 1) throw new DomainError("Assets are either found (1) or not found (0).");
      if (!l.allows_decimal && !Number.isInteger(value)) throw new DomainError(`${l.name} is counted in whole units.`);
      await tx`UPDATE stocktake_lines SET counted = ${round3(value)}, counted_by = ${actor.id}, counted_at = now(),
               note = coalesce(${input.notes?.[lineId]?.trim() || null}, note) WHERE id = ${lineId}`;
      changed++;
    }
    return { changed };
  }, sql);
}

/** Something on the shelf that wasn't expected there (bulk stock only; scan assets to find where they belong). */
export async function addFoundLine(actor: Actor, input: { stocktakeId: string; productId: string; homeLocationId: string; locationId: string; counted: number; note?: string | null }, sql = rootSql) {
  return inTransaction(async (tx) => {
    const s = await lockStocktake(tx, actor, input.stocktakeId, ["counting"]);
    const ids = (await subtree(tx, s.location_id)).map((r) => r.id);
    if (!ids.includes(input.locationId)) throw new DomainError("That place isn't inside the area being counted.");
    const [p] = await tx`SELECT tracking_type FROM products WHERE id = ${input.productId} AND organisation_id = ${actor.organisationId}`;
    if (!p) throw new DomainError("Equipment not found.", "not_found");
    if (p.tracking_type === "serialised") throw new DomainError("For a tagged item, scan its tag to see where it belongs.");
    if (!(input.counted > 0)) throw new DomainError("Enter how many you found.");
    await tx`INSERT INTO stocktake_lines (stocktake_id, product_id, home_location_id, location_id, expected, counted, counted_by, counted_at, note, added_during_count)
             VALUES (${s.id}, ${input.productId}, ${input.homeLocationId}, ${input.locationId}, 0, ${round3(input.counted)}, ${actor.id}, now(), ${input.note ?? null}, true)
             ON CONFLICT (stocktake_id, product_id, asset_id, home_location_id, location_id)
             DO UPDATE SET counted = EXCLUDED.counted, counted_by = EXCLUDED.counted_by, counted_at = now()`;
  }, sql);
}

export async function submitStocktake(actor: Actor, input: { stocktakeId: string }, sql = rootSql) {
  return inTransaction(async (tx) => {
    const s = await lockStocktake(tx, actor, input.stocktakeId, ["counting"]);
    const [{ missing }] = await tx`SELECT count(*)::int AS missing FROM stocktake_lines WHERE stocktake_id = ${s.id} AND counted IS NULL`;
    if (missing) throw new DomainError(`${missing} line(s) haven't been counted yet.`);
    await tx`UPDATE stocktakes SET status = 'submitted', submitted_by = ${actor.id}, submitted_at = now(), version = version + 1 WHERE id = ${s.id}`;
    await tx`UPDATE stocktake_lines SET outcome = 'matched' WHERE stocktake_id = ${s.id} AND counted = expected`;
    await audit(tx, actor, "stocktake", s.id, "stocktake.submit", `${s.reference} counted and submitted`);
  }, sql);
}

/**
 * Resolve one discrepancy. `adjust`: make the records match the count (bulk
 * correction, or asset marked missing with an issue). `accept`: leave stock as
 * recorded (e.g. it was found after the count). A note is always required.
 */
export async function reconcileLine(actor: Actor, input: { lineId: string; decision: "adjust" | "accept"; note: string }, sql = rootSql) {
  if (!input.note?.trim()) throw new DomainError("Add a note explaining the difference.");
  return inTransaction(async (tx) => {
    const [l] = await tx<{ id: string; stocktake_id: string; product_id: string; asset_id: string | null; home_location_id: string; location_id: string; expected: number; counted: number | null; outcome: string | null; name: string }[]>`
      SELECT l.*, p.name FROM stocktake_lines l JOIN products p ON p.id = l.product_id
      JOIN stocktakes s ON s.id = l.stocktake_id WHERE l.id = ${input.lineId} AND s.organisation_id = ${actor.organisationId} FOR UPDATE OF l`;
    if (!l) throw new DomainError("Line not found.", "not_found");
    const s = await lockStocktake(tx, actor, l.stocktake_id, ["submitted"]);
    if (l.outcome) throw new DomainError("This line is already resolved.", "conflict");
    const expected = n(l.expected), counted = n(l.counted);
    const note = `${s.reference}: ${input.note.trim()}`;
    if (input.decision === "accept") {
      await tx`UPDATE stocktake_lines SET outcome = 'accepted_no_change', outcome_note = ${input.note.trim()} WHERE id = ${l.id}`;
    } else if (l.asset_id) {
      const a = await lockAsset(tx, actor, l.asset_id);
      if (a.state !== "stored" || a.current_location_id !== l.location_id)
        throw new DomainError(`${a.asset_code} has moved since the count started (it's now ${a.state.replace(/_/g, " ")}). No change needed or recount it.`, "conflict");
      if (counted === 0) {
        const issue = await createIssueTx(tx, actor, { productId: l.product_id, assetId: a.id, homeLocationId: a.home_location_id, quantity: 1, kind: "missing",
          description: `Not found in stocktake. ${input.note.trim()}`, heldState: "missing" });
        await moveAsset(tx, actor, a, { type: "mark_missing", expectState: ["stored"], to: { state: "missing" }, issueId: issue.id, reason: note });
        await tx`UPDATE stocktake_lines SET outcome = 'marked_missing', outcome_note = ${input.note.trim()} WHERE id = ${l.id}`;
      } else await tx`UPDATE stocktake_lines SET outcome = 'matched', outcome_note = ${input.note.trim()} WHERE id = ${l.id}`;
    } else {
      const [b] = await tx<{ q: number }[]>`SELECT coalesce(sum(quantity), 0)::float8 AS q FROM stock_balances WHERE product_id = ${l.product_id}
        AND home_location_id = ${l.home_location_id} AND current_location_id = ${l.location_id} AND state = 'stored' AND custody_event_id IS NULL`;
      if (round3(n(b.q)) !== round3(expected))
        throw new DomainError(`${l.name} here has changed since the count started (${expected} then, ${n(b.q)} now). Recount it in a new stocktake.`, "conflict");
      const delta = round3(counted - expected);
      if (delta !== 0) {
        const place = { state: "stored" as const, locationId: l.location_id };
        await moveBulk(tx, actor, { type: "correction", productId: l.product_id, homeLocationId: l.home_location_id, quantity: Math.abs(delta),
          from: delta < 0 ? place : null, to: delta > 0 ? place : null, reason: note });
      }
      await tx`UPDATE stocktake_lines SET outcome = 'adjusted', outcome_note = ${input.note.trim()} WHERE id = ${l.id}`;
    }
    await audit(tx, actor, "stocktake", s.id, "stocktake.reconcile", `${l.name}: expected ${expected}, counted ${counted}; ${input.decision === "adjust" ? "records adjusted" : "no change"}. ${input.note.trim()}`);
    const [{ left }] = await tx`SELECT count(*)::int AS left FROM stocktake_lines WHERE stocktake_id = ${s.id} AND outcome IS NULL`;
    if (left === 0) {
      await tx`UPDATE stocktakes SET status = 'reconciled', reconciled_by = ${actor.id}, reconciled_at = now(), version = version + 1 WHERE id = ${s.id}`;
      await audit(tx, actor, "stocktake", s.id, "stocktake.reconciled", `${s.reference} reconciled`);
    }
  }, sql);
}

export async function cancelStocktake(actor: Actor, input: { stocktakeId: string }, sql = rootSql) {
  return inTransaction(async (tx) => {
    const s = await lockStocktake(tx, actor, input.stocktakeId, ["counting", "submitted"]);
    const [{ done }] = await tx`SELECT count(*)::int AS done FROM stocktake_lines WHERE stocktake_id = ${s.id} AND outcome IN ('adjusted', 'marked_missing')`;
    if (done) throw new DomainError("Some differences have already been reconciled; finish the rest instead.", "conflict");
    await tx`UPDATE stocktakes SET status = 'cancelled', version = version + 1 WHERE id = ${s.id}`;
    await audit(tx, actor, "stocktake", s.id, "stocktake.cancel", `${s.reference} cancelled`);
  }, sql);
}
