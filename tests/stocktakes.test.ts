import { beforeAll, describe, expect, it } from "vitest";
import { sql } from "@/server/db";
import { intakeAsset, intakeBulk } from "@/server/services/inventory";
import { addFoundLine, cancelStocktake, reconcileLine, recordCounts, startStocktake, submitStocktake } from "@/server/services/stocktakes";
import { makeLocation, makeOrg, makeProduct } from "./helpers";

let org: Awaited<ReturnType<typeof makeOrg>>;
let site: string, cupboard: string, shelf1: string, shelf2: string, cable: string, tape: string, amp: string;

beforeAll(async () => {
  org = await makeOrg();
  site = await makeLocation(org.orgId, "Site", "site");
  cupboard = await makeLocation(org.orgId, "Cupboard", "cupboard", site);
  shelf1 = await makeLocation(org.orgId, "Shelf 1", "shelf", cupboard);
  shelf2 = await makeLocation(org.orgId, "Shelf 2", "shelf", cupboard);
  cable = await makeProduct(org.orgId, "Cable", "bulk");
  tape = await makeProduct(org.orgId, "Tape", "consumable");
  const ampP = await makeProduct(org.orgId, "Amp", "serialised");
  await intakeBulk(org.admin, { productId: cable, homeLocationId: shelf1, quantity: 10 });
  await intakeBulk(org.admin, { productId: tape, homeLocationId: shelf2, quantity: 5 });
  amp = await intakeAsset(org.admin, { productId: ampP, assetCode: "AMP-S1", homeLocationId: shelf2 });
});

const lines = async (id: string) => sql`SELECT l.id, l.product_id, l.asset_id, l.expected::float8 AS expected, l.counted::float8 AS counted, l.outcome
  FROM stocktake_lines l WHERE stocktake_id = ${id} ORDER BY l.product_id`;
const stored = async (productId: string) =>
  Number((await sql`SELECT coalesce(sum(quantity),0)::float8 AS q FROM stock_balances WHERE product_id = ${productId} AND state = 'stored'`)[0].q);

describe("Stocktakes", () => {
  it("counts a cupboard, never changes stock on its own, and reconciles discrepancies with notes", async () => {
    const s = await startStocktake(org.admin, { locationId: cupboard });
    await expect(startStocktake(org.admin, { locationId: cupboard })).rejects.toThrow(/already open/);
    const ls = await lines(s.id);
    expect(ls).toHaveLength(3);
    const byProduct = (p: string) => ls.find((l) => l.product_id === p)!;
    const ampLine = ls.find((l) => l.asset_id === amp)!;
    await expect(submitStocktake(org.admin, { stocktakeId: s.id })).rejects.toThrow(/haven't been counted/);
    await expect(recordCounts(org.admin, { stocktakeId: s.id, counts: { [ampLine.id]: 2 } })).rejects.toThrow(/found \(1\)/);
    await recordCounts(org.admin, { stocktakeId: s.id, counts: { [byProduct(cable).id]: 8, [byProduct(tape).id]: 5, [ampLine.id]: 0 } });
    await addFoundLine(org.admin, { stocktakeId: s.id, productId: cable, homeLocationId: shelf1, locationId: shelf2, counted: 1, note: "On the wrong shelf" });
    expect(await stored(cable)).toBe(10); // counting changed nothing
    await submitStocktake(org.admin, { stocktakeId: s.id });

    const after = await lines(s.id);
    expect(after.find((l) => l.product_id === tape)!.outcome).toBe("matched");
    await expect(reconcileLine(org.admin, { lineId: byProduct(cable).id, decision: "adjust", note: "" })).rejects.toThrow(/note/);
    await reconcileLine(org.admin, { lineId: byProduct(cable).id, decision: "adjust", note: "Two cables binned last month" });
    expect(await stored(cable)).toBe(8);
    const found = after.find((l) => l.product_id === cable && Number(l.expected) === 0)!;
    await reconcileLine(org.admin, { lineId: found.id, decision: "adjust", note: "Extra one found on shelf 2" });
    expect(await stored(cable)).toBe(9);
    await reconcileLine(org.admin, { lineId: ampLine.id, decision: "adjust", note: "Not seen since summer" });
    expect((await sql`SELECT state FROM assets WHERE id = ${amp}`)[0].state).toBe("missing");
    expect((await sql`SELECT kind, held_state FROM issues WHERE asset_id = ${amp}`)[0]).toMatchObject({ kind: "missing", held_state: "missing" });
    expect((await sql`SELECT status FROM stocktakes WHERE id = ${s.id}`)[0].status).toBe("reconciled");
    const corrections = await sql`SELECT reason FROM inventory_movements WHERE product_id = ${cable} AND movement_type = 'correction'`;
    expect(corrections.every((c) => c.reason.startsWith(s.reference))).toBe(true);
  });

  it("refuses to correct a line whose stock moved after counting started", async () => {
    const s = await startStocktake(org.admin, { locationId: shelf1 });
    const [l] = await lines(s.id);
    await recordCounts(org.admin, { stocktakeId: s.id, counts: { [l.id]: 5 } });
    await submitStocktake(org.admin, { stocktakeId: s.id });
    await intakeBulk(org.admin, { productId: cable, homeLocationId: shelf1, quantity: 1 });
    await expect(reconcileLine(org.admin, { lineId: l.id, decision: "adjust", note: "x" })).rejects.toThrow(/changed since/);
    await cancelStocktake(org.admin, { stocktakeId: s.id });
    expect((await sql`SELECT status FROM stocktakes WHERE id = ${s.id}`)[0].status).toBe("cancelled");
  });
});
