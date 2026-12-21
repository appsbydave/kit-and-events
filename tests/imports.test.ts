import { beforeAll, describe, expect, it } from "vitest";
import { parseCsv, toCsv } from "@/lib/csv";
import { sql } from "@/server/db";
import { applyImport, previewImport } from "@/server/services/imports";
import { makeOrg } from "./helpers";

let org: Awaited<ReturnType<typeof makeOrg>>;
beforeAll(async () => { org = await makeOrg(); });

describe("CSV helpers", () => {
  it("round-trips quotes, commas and new lines, and defuses formulas", () => {
    const text = toCsv(["a", "b"], [['He said "hi", then left', "line1\nline2"], ["=SUM(A1)", -3]]);
    expect(parseCsv(text)).toEqual([["a", "b"], ['He said "hi", then left', "line1\nline2"], ["'=SUM(A1)", "-3"]]);
  });
});

describe("Test 24: CSV import", () => {
  it("imports locations in order, skips existing ones and reports bad rows", async () => {
    const csv = [
      "Location path,Type,Code",
      "Ministry Centre,site,MC",
      "Ministry Centre > Pentland Cupboard,cupboard,",
      "Ministry Centre > Nowhere > Shelf,shelf,", // parent missing
      "Ministry Centre > Lobby,spaceship,", // bad type
    ].join("\n");
    const p = await previewImport(org.admin, { kind: "locations", mode: "create", csv });
    expect(p.counts).toEqual({ create: 2, update: 0, skip: 0, error: 2 });
    await expect(applyImport(org.admin, { kind: "locations", mode: "create", csv, onlyIfNoErrors: true })).rejects.toThrow(/nothing was imported/);
    expect((await sql`SELECT count(*)::int AS n FROM locations WHERE organisation_id = ${org.orgId}`)[0].n).toBe(0);
    const r = await applyImport(org.admin, { kind: "locations", mode: "create", csv, onlyIfNoErrors: false });
    expect(r.created).toBe(2);
    expect(r.failed.map((f) => f.line)).toEqual([4, 5]);
    const again = await previewImport(org.admin, { kind: "locations", mode: "create", csv: "path,type\nministry centre → pentland cupboard,cupboard" });
    expect(again.rows[0].status).toBe("skip");
  });

  it("creates equipment, refuses duplicates unless updating, and never changes tracking type", async () => {
    const csv = "code,name,tracking_type,category\nCAB-1,XLR cable 10m,bulk,Cables\nSPK-1,Speaker,serialised,Audio\nCAB-1,Dup in file,bulk,";
    const p = await previewImport(org.admin, { kind: "products", mode: "create", csv });
    expect(p.rows.map((r) => r.status)).toEqual(["create", "create", "error"]);
    expect(p.rows[0].messages.join()).toMatch(/New category "Cables"/);
    await applyImport(org.admin, { kind: "products", mode: "create", csv, onlyIfNoErrors: false });
    const dup = await previewImport(org.admin, { kind: "products", mode: "create", csv: "code,name,tracking_type\ncab-1,Other,bulk" });
    expect(dup.rows[0].messages[0]).toMatch(/already exists/);
    const upd = await previewImport(org.admin, { kind: "products", mode: "create_or_update", csv: "code,name,tracking_type\nCAB-1,XLR cable (10 m),bulk\nSPK-1,Speaker,bulk" });
    expect(upd.rows.map((r) => r.status)).toEqual(["update", "error"]);
    const r = await applyImport(org.admin, { kind: "products", mode: "create_or_update", csv: "code,name,tracking_type\nCAB-1,XLR cable (10 m),bulk", onlyIfNoErrors: true });
    expect(r.updated).toBe(1);
    expect((await sql`SELECT name FROM products WHERE organisation_id = ${org.orgId} AND code = 'CAB-1'`)[0].name).toBe("XLR cable (10 m)");
  });

  it("imports assets and opening stock as audited intake movements, with clear errors", async () => {
    const assets = "Equipment code,Asset tag,Home location,Purchase date\nSPK-1,SPK-01,Ministry Centre > Pentland Cupboard,01/09/2024\nSPK-1,SPK-02,Ministry Centre > Attic,\nCAB-1,X-1,Ministry Centre > Pentland Cupboard,31/02/2024";
    const pa = await previewImport(org.admin, { kind: "assets", mode: "create", csv: assets });
    expect(pa.rows.map((r) => r.status)).toEqual(["create", "error", "error"]);
    expect(pa.rows[1].messages[0]).toMatch(/not found/);
    expect(pa.rows[2].messages.join(" ")).toMatch(/counted in quantity.*valid DD\/MM\/YYYY/);
    const ra = await applyImport(org.admin, { kind: "assets", mode: "create", csv: assets, onlyIfNoErrors: false });
    expect(ra.created).toBe(1);
    const again = await previewImport(org.admin, { kind: "assets", mode: "create", csv: assets });
    expect(again.rows[0].messages[0]).toMatch(/already exists/);

    const stock = "code,location,qty\nCAB-1,Ministry Centre > Pentland Cupboard,12\nCAB-1,Ministry Centre > Pentland Cupboard,3\nCAB-1,Ministry Centre > Pentland Cupboard,-1";
    const ps = await previewImport(org.admin, { kind: "stock", mode: "create", csv: stock });
    expect(ps.rows.map((r) => r.status)).toEqual(["create", "error", "error"]);
    await applyImport(org.admin, { kind: "stock", mode: "create", csv: stock, onlyIfNoErrors: false });
    const [{ q }] = await sql`SELECT sum(quantity)::float8 AS q FROM stock_balances b JOIN products p ON p.id = b.product_id WHERE p.organisation_id = ${org.orgId} AND p.code = 'CAB-1'`;
    expect(q).toBe(12);
    const moves = await sql`SELECT movement_type, reason FROM inventory_movements m JOIN products p ON p.id = m.product_id WHERE p.organisation_id = ${org.orgId}`;
    expect(moves.every((m) => m.movement_type === "intake" && /Imported/.test(m.reason))).toBe(true);
    const more = await previewImport(org.admin, { kind: "stock", mode: "create", csv: "code,location,qty\nCAB-1,Ministry Centre > Pentland Cupboard,2" });
    expect(more.rows[0].messages[0]).toMatch(/Adds to the 12/);
    const log = await sql`SELECT summary FROM audit_log WHERE organisation_id = ${org.orgId} AND entity_type = 'import'`;
    expect(log.length).toBeGreaterThanOrEqual(5);
  });

  it("refuses an unmapped required column", async () => {
    const p = await previewImport(org.admin, { kind: "stock", mode: "create", csv: "foo,bar\n1,2" });
    expect(p.missingRequired).toEqual(["Equipment code", "Home location", "Quantity"]);
    expect(p.counts.error).toBe(1);
  });
});
