/**
 * Issues & maintenance.
 *
 * An issue records a problem with equipment. If it takes stock out of service,
 * that stock moves to 'quarantined' (or 'missing') through a ledger movement
 * linked to the issue, so it can't be reserved, picked or dispatched. Resolving
 * the issue moves it back into service ('release') or writes it off. Issues are
 * never deleted: history stays on the product, asset and event.
 */
import { z } from "zod";
import { sql as rootSql } from "@/server/db";
import { DomainError } from "@/server/errors";
import { round3 } from "./availability-core";
import {
  alreadyApplied, inTransaction, lockAsset, moveAsset, moveBulk, type Actor, type Place, type Tx,
} from "./inventory";
import { audit } from "./reservations";

export const ISSUE_KINDS = ["damaged", "faulty", "incomplete", "missing", "unsafe", "other"] as const;
export const SEVERITIES = ["low", "medium", "high", "unsafe"] as const;
export type IssueKind = (typeof ISSUE_KINDS)[number];
export type Severity = (typeof SEVERITIES)[number];
export const OPEN_STATUSES = ["open", "in_repair", "awaiting_parts"] as const;

export const KIND_LABELS: Record<IssueKind, string> = {
  damaged: "Damaged", faulty: "Faulty", incomplete: "Incomplete", missing: "Missing", unsafe: "Unsafe", other: "Other",
};
export const STATUS_LABELS: Record<string, string> = {
  open: "Open", in_repair: "In repair", awaiting_parts: "Awaiting parts", resolved: "Resolved", written_off: "Written off",
};

const n = (v: unknown) => Number(v);

interface NewIssue {
  productId: string;
  assetId?: string | null;
  homeLocationId: string;
  quantity: number;
  kind: IssueKind;
  severity?: Severity;
  description: string;
  heldState: "quarantined" | "missing" | null;
  stockLocationId?: string | null;
  eventId?: string | null;
  allocationId?: string | null;
  assignedTo?: string | null;
  idempotencyKey?: string | null;
}

/** True if an issue was already raised with this key (a double-tap or retry). Serialises concurrent retries. */
async function issueExists(tx: Tx, actor: Actor, key: string | null) {
  if (!key) return false;
  await tx`SELECT pg_advisory_xact_lock(hashtextextended(${actor.organisationId + ":" + key}, 0))`;
  const r = await tx`SELECT 1 FROM issues WHERE organisation_id = ${actor.organisationId} AND idempotency_key = ${key}`;
  return r.length > 0;
}

/**
 * Insert an issue row (no stock change). Used inside other transactions, e.g.
 * when a return is received damaged or an item is marked missing.
 */
export async function createIssueTx(tx: Tx, actor: Actor, i: NewIssue): Promise<{ id: string; reference: string }> {
  if (!i.description?.trim()) throw new DomainError("Describe the problem.");
  const [{ n: seq }] = await tx<{ n: string }[]>`SELECT nextval('issue_reference_seq')::text AS n`;
  const reference = `IS-${seq.padStart(5, "0")}`;
  const severity: Severity = i.kind === "unsafe" ? "unsafe" : (i.severity ?? "medium");
  const [row] = await tx<{ id: string }[]>`
    INSERT INTO issues (organisation_id, reference, product_id, asset_id, home_location_id, quantity, kind, severity, description,
                        held_state, stock_location_id, event_id, allocation_id, reported_by, assigned_to, idempotency_key)
    VALUES (${actor.organisationId}, ${reference}, ${i.productId}, ${i.assetId ?? null}, ${i.homeLocationId}, ${round3(i.quantity)},
            ${i.kind}, ${severity}, ${i.description.trim()}, ${i.heldState}, ${i.stockLocationId ?? null},
            ${i.eventId ?? null}, ${i.allocationId ?? null}, ${actor.id}, ${i.assignedTo ?? null}, ${i.idempotencyKey ?? null})
    RETURNING id`;
  await audit(tx, actor, "issue", row.id, "issue.report", `${reference} reported: ${KIND_LABELS[i.kind]} (${round3(i.quantity)})`);
  if (i.eventId) await audit(tx, actor, "event", i.eventId, "issue.report", `${reference}: ${KIND_LABELS[i.kind]}, ${i.description.trim()}`);
  return { id: row.id, reference };
}

// ---------------------------------------------------------------------------
// Report from inventory (stock in the store)
// ---------------------------------------------------------------------------

export const reportSchema = z.object({
  productId: z.string().uuid(),
  assetId: z.string().uuid().nullish(),
  /** Bulk: which pool and where it physically is. */
  homeLocationId: z.string().uuid().nullish(),
  fromLocationId: z.string().uuid().nullish(),
  quantity: z.coerce.number().positive("Quantity must be greater than zero.").optional(),
  kind: z.enum(ISSUE_KINDS),
  severity: z.enum(SEVERITIES).default("medium"),
  description: z.string().trim().min(3, "Describe the problem."),
  takeOutOfService: z.boolean().default(true),
  assignedTo: z.string().uuid().nullish(),
  eventId: z.string().uuid().nullish(),
  idempotencyKey: z.string().nullish(),
});

/**
 * Report a problem with stock that is in the store. Unsafe items are always taken
 * out of service. Missing items leave stock as 'missing'; others go to quarantine
 * where they are.
 */
export async function reportIssue(actor: Actor, raw: z.input<typeof reportSchema>, sql = rootSql) {
  const input = reportSchema.parse(raw);
  const outOfService = input.takeOutOfService || input.kind === "unsafe" || input.kind === "missing";
  return inTransaction(async (tx) => {
    const key = input.idempotencyKey ? `issue:${input.idempotencyKey}` : null;
    if (await issueExists(tx, actor, key)) return { duplicate: true as const };
    const [p] = await tx<{ tracking_type: string; name: string; allows_decimal: boolean }[]>`
      SELECT tracking_type, name, allows_decimal FROM products WHERE id = ${input.productId} AND organisation_id = ${actor.organisationId}`;
    if (!p) throw new DomainError("Equipment not found.", "not_found");

    if (input.assetId) {
      const asset = await lockAsset(tx, actor, input.assetId);
      if (asset.product_id !== input.productId) throw new DomainError("That asset is not this equipment.");
      const inStore = ["stored", "awaiting_putaway", "awaiting_inspection"].includes(asset.state);
      const hold = outOfService && inStore;
      if (outOfService && !inStore && asset.state !== "quarantined" && asset.state !== "missing")
        throw new DomainError(`${asset.asset_code} is ${asset.state.replace(/_/g, " ")}. Record the problem when it comes back (Returns), or untick "take out of service".`, "conflict");
      const heldState = hold ? (input.kind === "missing" ? "missing" : "quarantined") : null;
      const issue = await createIssueTx(tx, actor, {
        productId: input.productId, assetId: asset.id, homeLocationId: asset.home_location_id, quantity: 1, kind: input.kind,
        severity: input.severity, description: input.description, heldState,
        stockLocationId: heldState === "quarantined" ? asset.current_location_id : null, eventId: input.eventId, assignedTo: input.assignedTo, idempotencyKey: key,
      });
      if (hold) {
        const to: Place = heldState === "missing" ? { state: "missing" } : { state: "quarantined", locationId: asset.current_location_id };
        await moveAsset(tx, actor, asset, {
          type: heldState === "missing" ? "mark_missing" : "quarantine", to, issueId: issue.id,
          condition: ["damaged", "faulty", "incomplete"].includes(input.kind) ? (input.kind as "damaged") : null,
          reason: `${issue.reference}: ${input.description}`, idempotencyKey: key ? key + "#0" : null,
        });
      }
      return { duplicate: false as const, ...issue };
    }

    // Bulk / consumable
    if (!input.homeLocationId) throw new DomainError("Choose which stock (home location) has the problem.");
    const qty = round3(input.quantity ?? 0);
    if (!(qty > 0)) throw new DomainError("Quantity must be greater than zero.");
    if (!p.allows_decimal && !Number.isInteger(qty)) throw new DomainError(`${p.name} is counted in whole units.`);
    const from = input.fromLocationId ?? input.homeLocationId;
    const heldState = outOfService ? (input.kind === "missing" ? "missing" : "quarantined") : null;
    const issue = await createIssueTx(tx, actor, {
      productId: input.productId, homeLocationId: input.homeLocationId, quantity: qty, kind: input.kind, severity: input.severity,
      description: input.description, heldState, stockLocationId: heldState === "quarantined" ? from : null,
      eventId: input.eventId, assignedTo: input.assignedTo, idempotencyKey: key,
    });
    if (heldState) {
      await moveBulk(tx, actor, {
        type: heldState === "missing" ? "mark_missing" : "quarantine", productId: input.productId, homeLocationId: input.homeLocationId,
        quantity: qty, from: { state: "stored", locationId: from },
        to: heldState === "missing" ? { state: "missing" } : { state: "quarantined", locationId: from },
        issueId: issue.id, reason: `${issue.reference}: ${input.description}`, idempotencyKey: key ? key + "#0" : null,
      });
    }
    return { duplicate: false as const, ...issue };
  }, sql);
}

// ---------------------------------------------------------------------------
// Report from the pick list (reserved, not yet picked)
// ---------------------------------------------------------------------------

/**
 * The picker can't find an item, or finds it damaged. The item comes out of
 * service, the reservation shrinks by that much (so the event shows a shortage
 * for the manager to re-reserve), and an issue is raised against the event.
 */
export async function reportPickProblem(
  actor: Actor,
  input: { allocationId: string; kind: IssueKind; quantity?: number; fromLocationId?: string | null; description: string; idempotencyKey?: string | null },
  sql = rootSql,
) {
  if (!input.description?.trim()) throw new DomainError("Describe the problem.");
  return inTransaction(async (tx) => {
    const key = input.idempotencyKey ? `pickissue:${input.idempotencyKey}` : null;
    if (await issueExists(tx, actor, key)) return { duplicate: true as const };
    const [a] = await tx<{ id: string; event_id: string; product_id: string; asset_id: string | null; pool_location_id: string; quantity: number; qty_picked: number; status: string; product_name: string; allows_decimal: boolean; event_status: string }[]>`
      SELECT a.id, a.event_id, a.product_id, a.asset_id, a.pool_location_id, a.quantity, a.qty_picked, a.status, p.name AS product_name, p.allows_decimal, e.status AS event_status
      FROM allocations a JOIN products p ON p.id = a.product_id JOIN events e ON e.id = a.event_id
      WHERE a.id = ${input.allocationId} AND a.organisation_id = ${actor.organisationId} FOR UPDATE OF a`;
    if (!a) throw new DomainError("Reservation line not found.", "not_found");
    if (["closed", "cancelled"].includes(a.event_status)) throw new DomainError("This event is closed.", "conflict");
    if (a.status === "released") throw new DomainError("This line is no longer reserved.", "conflict");
    const unpicked = round3(n(a.quantity) - n(a.qty_picked));
    const qty = round3(input.quantity ?? unpicked);
    if (!(qty > 0)) throw new DomainError("Quantity must be greater than zero.");
    if (!a.allows_decimal && !Number.isInteger(qty)) throw new DomainError(`${a.product_name} is counted in whole units.`);
    if (qty > unpicked + 1e-9) throw new DomainError(`Only ${unpicked} of ${a.product_name} on this line is still to pick.`, "conflict");
    const heldState = input.kind === "missing" ? "missing" : "quarantined";

    if (a.asset_id) {
      const asset = await lockAsset(tx, actor, a.asset_id);
      if (asset.state !== "stored") throw new DomainError(`${asset.asset_code} is ${asset.state.replace(/_/g, " ")}, not on the shelf.`, "conflict");
      const issue = await createIssueTx(tx, actor, {
        productId: a.product_id, assetId: asset.id, homeLocationId: asset.home_location_id, quantity: 1, kind: input.kind,
        description: input.description, heldState, stockLocationId: heldState === "quarantined" ? asset.current_location_id : null,
        eventId: a.event_id, allocationId: a.id, idempotencyKey: key,
      });
      await moveAsset(tx, actor, asset, {
        type: heldState === "missing" ? "mark_missing" : "quarantine", expectState: ["stored"],
        to: heldState === "missing" ? { state: "missing" } : { state: "quarantined", locationId: asset.current_location_id },
        condition: ["damaged", "faulty", "incomplete"].includes(input.kind) ? (input.kind as "damaged") : null,
        issueId: issue.id, eventId: a.event_id, reason: `${issue.reference}: ${input.description}`, idempotencyKey: key ? key + "#0" : null,
      });
      await tx`UPDATE allocations SET status = 'released', version = version + 1, updated_at = now() WHERE id = ${a.id}`;
      return { duplicate: false as const, ...issue, quantity: 1 };
    }

    const from = input.fromLocationId ?? a.pool_location_id;
    const issue = await createIssueTx(tx, actor, {
      productId: a.product_id, homeLocationId: a.pool_location_id, quantity: qty, kind: input.kind, description: input.description,
      heldState, stockLocationId: heldState === "quarantined" ? from : null, eventId: a.event_id, allocationId: a.id, idempotencyKey: key,
    });
    await moveBulk(tx, actor, {
      type: heldState === "missing" ? "mark_missing" : "quarantine", productId: a.product_id, homeLocationId: a.pool_location_id, quantity: qty,
      from: { state: "stored", locationId: from },
      to: heldState === "missing" ? { state: "missing" } : { state: "quarantined", locationId: from },
      issueId: issue.id, eventId: a.event_id, reason: `${issue.reference}: ${input.description}`, idempotencyKey: key ? key + "#0" : null,
    });
    const left = round3(n(a.quantity) - qty);
    if (left > 0) await tx`UPDATE allocations SET quantity = ${left}, version = version + 1, updated_at = now() WHERE id = ${a.id}`;
    else await tx`UPDATE allocations SET status = 'released', version = version + 1, updated_at = now() WHERE id = ${a.id}`;
    return { duplicate: false as const, ...issue, quantity: qty };
  }, sql);
}

// ---------------------------------------------------------------------------
// Working an issue
// ---------------------------------------------------------------------------

interface IssueRow {
  id: string; reference: string; product_id: string; asset_id: string | null; home_location_id: string; quantity: number;
  kind: IssueKind; held_state: "quarantined" | "missing" | null; stock_location_id: string | null; event_id: string | null;
  allocation_id: string | null; status: string; version: number; tracking_type: string; allocation_dispatched: number | null;
}

async function lockIssue(tx: Tx, actor: Actor, id: string): Promise<IssueRow> {
  const [i] = await tx<IssueRow[]>`
    SELECT i.*, p.tracking_type, a.qty_dispatched AS allocation_dispatched
    FROM issues i JOIN products p ON p.id = i.product_id LEFT JOIN allocations a ON a.id = i.allocation_id
    WHERE i.id = ${id} AND i.organisation_id = ${actor.organisationId} FOR UPDATE OF i`;
  if (!i) throw new DomainError("Issue not found.", "not_found");
  i.quantity = n(i.quantity);
  return i;
}
const isOpen = (s: string) => (OPEN_STATUSES as readonly string[]).includes(s);

/** Missing stock that left with an event is still the event's: it is found through the event's Returns tab. */
function eventCustodyMissing(i: IssueRow) {
  return i.held_state === "missing" && i.allocation_id !== null && n(i.allocation_dispatched) > 0;
}

export const updateSchema = z.object({
  issueId: z.string().uuid(),
  version: z.coerce.number().int(),
  status: z.enum(OPEN_STATUSES),
  severity: z.enum(SEVERITIES),
  assignedTo: z.string().uuid().nullish(),
  expectedCompletion: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullish(),
  note: z.string().trim().max(2000).nullish(),
});

export async function updateIssue(actor: Actor, raw: z.input<typeof updateSchema>, sql = rootSql) {
  const input = updateSchema.parse(raw);
  return inTransaction(async (tx) => {
    const i = await lockIssue(tx, actor, input.issueId);
    if (!isOpen(i.status)) throw new DomainError("This issue is already closed.", "conflict");
    if (i.version !== input.version) throw new DomainError("Someone else changed this issue. Reload and try again.", "conflict");
    if (input.assignedTo) {
      const [u] = await tx`SELECT 1 FROM users WHERE id = ${input.assignedTo} AND organisation_id = ${actor.organisationId} AND is_active`;
      if (!u) throw new DomainError("Choose an active user to assign.");
    }
    await tx`UPDATE issues SET status = ${input.status}, severity = ${i.kind === "unsafe" ? "unsafe" : input.severity},
             assigned_to = ${input.assignedTo ?? null}, expected_completion = ${input.expectedCompletion ?? null},
             version = version + 1, updated_at = now() WHERE id = ${i.id}`;
    await audit(tx, actor, "issue", i.id, "issue.update", input.note?.trim() || `Status ${STATUS_LABELS[input.status]}`,
      { status: input.status, severity: input.severity, assignedTo: input.assignedTo ?? null, expectedCompletion: input.expectedCompletion ?? null });
  }, sql);
}

/** Move quarantined stock to where it is being repaired (still out of service). */
export async function moveIssueStock(actor: Actor, input: { issueId: string; toLocationId: string; idempotencyKey?: string | null }, sql = rootSql) {
  return inTransaction(async (tx) => {
    const key = input.idempotencyKey ? `issuemove:${input.idempotencyKey}` : null;
    if (key && await alreadyApplied(tx, actor, key)) return { duplicate: true };
    const i = await lockIssue(tx, actor, input.issueId);
    if (!isOpen(i.status)) throw new DomainError("This issue is already closed.", "conflict");
    if (i.held_state !== "quarantined" || !i.stock_location_id) throw new DomainError("This issue isn't holding any stock in quarantine.");
    if (i.stock_location_id === input.toLocationId) return { duplicate: false };
    const [l] = await tx`SELECT is_archived FROM locations WHERE id = ${input.toLocationId} AND organisation_id = ${actor.organisationId}`;
    if (!l || l.is_archived) throw new DomainError("Choose an active location.");
    const m = { type: "relocate" as const, issueId: i.id, reason: `${i.reference}: moved for repair`, idempotencyKey: key };
    if (i.asset_id) {
      const asset = await lockAsset(tx, actor, i.asset_id);
      await moveAsset(tx, actor, asset, { ...m, expectState: ["quarantined"], to: { state: "quarantined", locationId: input.toLocationId } });
    } else {
      await moveBulk(tx, actor, { ...m, productId: i.product_id, homeLocationId: i.home_location_id, quantity: i.quantity,
        from: { state: "quarantined", locationId: i.stock_location_id }, to: { state: "quarantined", locationId: input.toLocationId } });
    }
    await tx`UPDATE issues SET stock_location_id = ${input.toLocationId}, version = version + 1, updated_at = now() WHERE id = ${i.id}`;
    return { duplicate: false };
  }, sql);
}

export const RESOLUTIONS = ["repaired", "no_fault", "found", "written_off"] as const;
export type Resolution = (typeof RESOLUTIONS)[number];

/**
 * Close an issue.
 *  - repaired / no_fault: quarantined stock goes back into service ('release') at
 *    `toLocationId` (default: its home). Asset condition becomes good.
 *  - found: missing stock (not in an event's custody) is back, stored at `toLocationId`.
 *  - written_off: the held stock leaves the inventory ('write_off'); an asset is retired.
 * Needs a note. Note-only issues just close.
 */
export async function resolveIssue(
  actor: Actor,
  input: { issueId: string; outcome: Resolution; notes: string; toLocationId?: string | null; idempotencyKey?: string | null },
  sql = rootSql,
) {
  if (!input.notes?.trim()) throw new DomainError("Add resolution notes (what was done).");
  return inTransaction(async (tx) => {
    const key = input.idempotencyKey ? `issueresolve:${input.idempotencyKey}` : null;
    if (key && await alreadyApplied(tx, actor, key)) return { duplicate: true };
    const i = await lockIssue(tx, actor, input.issueId);
    if (!isOpen(i.status)) throw new DomainError("This issue is already closed.", "conflict");
    const reason = `${i.reference}: ${input.notes.trim()}`;
    const to = input.toLocationId ?? i.home_location_id;

    if (i.held_state && eventCustodyMissing(i) && input.outcome !== "written_off")
      throw new DomainError("This went missing at an event. If it turns up, use Found on the event's Returns tab; that closes this issue.");
    if (input.outcome === "found" && i.held_state !== "missing") throw new DomainError("Only missing items can be marked found.");
    if ((input.outcome === "repaired" || input.outcome === "no_fault") && i.held_state === "missing")
      throw new DomainError("This item is missing. Mark it found or write it off.");

    if (i.held_state) {
      const [l] = await tx`SELECT is_archived FROM locations WHERE id = ${to} AND organisation_id = ${actor.organisationId}`;
      if (input.outcome !== "written_off" && (!l || l.is_archived)) throw new DomainError("Choose an active location to put it back.");
      const from: Place = i.held_state === "missing"
        ? { state: "missing", eventId: eventCustodyMissing(i) ? i.event_id : null }
        : { state: "quarantined", locationId: i.stock_location_id };
      const dest: Place | null = input.outcome === "written_off" ? null : { state: "stored", locationId: to };
      const type = input.outcome === "written_off" ? "write_off" as const : input.outcome === "found" ? "found" as const : "release" as const;
      if (i.asset_id) {
        const asset = await lockAsset(tx, actor, i.asset_id);
        await moveAsset(tx, actor, asset, {
          type, expectState: [i.held_state], to: dest, issueId: i.id, reason, idempotencyKey: key,
          condition: dest && input.outcome !== "found" ? "good" : null,
        });
      } else {
        await moveBulk(tx, actor, { type, productId: i.product_id, homeLocationId: i.home_location_id, quantity: i.quantity, from, to: dest, issueId: i.id, reason, idempotencyKey: key });
      }
    }
    const status = input.outcome === "written_off" ? "written_off" : "resolved";
    await tx`UPDATE issues SET status = ${status}, resolution_notes = ${`${RESOLUTION_LABELS[input.outcome]}: ${input.notes.trim()}`},
             resolved_by = ${actor.id}, resolved_at = now(), version = version + 1, updated_at = now() WHERE id = ${i.id}`;
    await audit(tx, actor, "issue", i.id, "issue.resolve", `${i.reference} ${RESOLUTION_LABELS[input.outcome].toLowerCase()}: ${input.notes.trim()}`);
    if (i.event_id) await audit(tx, actor, "event", i.event_id, "issue.resolve", `${i.reference} ${RESOLUTION_LABELS[input.outcome].toLowerCase()}`);
    return { duplicate: false };
  }, sql);
}

export const RESOLUTION_LABELS: Record<Resolution, string> = {
  repaired: "Repaired, back in service", no_fault: "No fault found, back in service", found: "Found", written_off: "Written off",
};

/** Called by the event's Found action: closes that line's missing issues once nothing on it is missing. */
export async function resolveFoundForAllocationTx(tx: Tx, actor: Actor, allocationId: string) {
  const [a] = await tx<{ qty_missing: number }[]>`SELECT qty_missing FROM allocations WHERE id = ${allocationId}`;
  if (!a || n(a.qty_missing) > 0) return;
  const rows = await tx<{ id: string; reference: string }[]>`
    UPDATE issues SET status = 'resolved', resolution_notes = 'Found: returned through the event', resolved_by = ${actor.id},
           resolved_at = now(), version = version + 1, updated_at = now()
    WHERE allocation_id = ${allocationId} AND kind = 'missing' AND status IN ('open', 'in_repair', 'awaiting_parts')
    RETURNING id, reference`;
  for (const r of rows) await audit(tx, actor, "issue", r.id, "issue.resolve", `${r.reference} found`);
}
