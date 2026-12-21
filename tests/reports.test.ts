import { beforeAll, describe, expect, it } from "vitest";
import { sql } from "@/server/db";
import { intakeAsset, intakeBulk } from "@/server/services/inventory";
import { REPORTS, londonDay, resolveRange, runReport, type ReportKind } from "@/server/services/reports";
import { reserveBulk } from "@/server/services/reservations";
import { makeEventAt, makeLocation, makeOrg, makeProduct } from "./helpers";

let org: Awaited<ReturnType<typeof makeOrg>>;
let shelf: string, chair: string, tape: string;

beforeAll(async () => {
  org = await makeOrg();
  const site = await makeLocation(org.orgId, "Hall", "site");
  shelf = await makeLocation(org.orgId, "Rack", "shelf", site);
  chair = await makeProduct(org.orgId, "Chair", "bulk");
  tape = await makeProduct(org.orgId, "Tape", "consumable");
  const amp = await makeProduct(org.orgId, "Amp", "serialised");
  await intakeBulk(org.admin, { productId: chair, homeLocationId: shelf, quantity: 10 });
  await intakeBulk(org.admin, { productId: tape, homeLocationId: shelf, quantity: 2 });
  await intakeAsset(org.admin, { productId: amp, assetCode: "AMP-R1", homeLocationId: shelf });
  await sql`UPDATE products SET min_stock = 5 WHERE id = ${tape}`;
  // Two events on different days: peak booked is the larger, not the sum.
  const a = await makeEventAt(org.admin, "2027-05-01T09:00Z", "2027-05-01T17:00Z");
  const b = await makeEventAt(org.admin, "2027-05-03T09:00Z", "2027-05-03T17:00Z");
  await reserveBulk(org.admin, { eventId: a, productId: chair, poolLocationId: shelf, quantity: 6 });
  await reserveBulk(org.admin, { eventId: b, productId: chair, poolLocationId: shelf, quantity: 4 });
});

describe("Reports", () => {
  it("availability uses the peak booking in the window, not the sum", async () => {
    const r = await runReport(org.admin, "availability", { from: "2027-04-30", to: "2027-05-04" });
    expect(r.rows.find((x) => x.name === "Chair")).toMatchObject({ usable: "10", booked: "6", free: "4" });
    const one = await runReport(org.admin, "availability", { from: "2027-05-03", to: "2027-05-03" });
    expect(one.rows.find((x) => x.name === "Chair")).toMatchObject({ booked: "4", free: "6" });
  });

  it("low stock, by location and utilisation reflect the records", async () => {
    const low = await runReport(org.admin, "low_stock");
    expect(low.rows).toEqual([expect.objectContaining({ name: "Tape", stored: "2", min: "5", need: "3" })]);
    const loc = await runReport(org.admin, "by_location");
    expect(loc.rows.map((r) => r.name).sort()).toEqual(["Amp", "Chair", "Tape"]);
    const util = await runReport(org.admin, "utilisation", { from: "2027-05-01", to: "2027-05-01" });
    // 6 of 10 chairs booked for 8 of 24 hours = 20%.
    expect(util.rows.find((x) => x.name === "Chair")).toMatchObject({ events: 1, pct: "20%" });
  });

  it("every report runs and only sees its own organisation", async () => {
    const other = await makeOrg();
    for (const k of Object.keys(REPORTS) as ReportKind[]) {
      const mine = await runReport(org.admin, k);
      expect(Array.isArray(mine.rows)).toBe(true);
      const theirs = await runReport(other.admin, k);
      expect(theirs.rows.filter((r) => ["Chair", "Tape", "Amp"].includes(String(r.name)))).toHaveLength(0);
    }
  });

  it("date ranges default sensibly and are put in order", () => {
    expect(resolveRange("shortages", {})).toBeNull();
    expect(resolveRange("movements", {})).toEqual({ from: londonDay(-30), to: londonDay(0) });
    expect(resolveRange("availability", { from: "2027-06-10", to: "2027-06-01" })).toEqual({ from: "2027-06-01", to: "2027-06-10" });
    expect(resolveRange("availability", { from: "nonsense" })!.from).toBe(londonDay(0));
  });
});
