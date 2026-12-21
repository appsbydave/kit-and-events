import { beforeAll, describe, expect, it } from "vitest";
import { sql } from "@/server/db";
import { intakeBulk } from "@/server/services/inventory";
import { addRequirement, applyKit, applyTemplate } from "@/server/services/events";
import {
  addKitComponent,
  addTemplateItem,
  createKit,
  createTemplate,
  duplicateKit,
  kitBuildability,
  moveKitComponent,
  removeKitComponent,
  removeAccessory,
  setAccessory,
  setKitArchived,
  setSubstitute,
  updateKit,
  updateKitComponent,
  updateTemplateItem,
} from "@/server/services/kits";
import { makeEventAt, makeLocation, makeOrg, makeProduct } from "./helpers";

let org: Awaited<ReturnType<typeof makeOrg>>;
let siteA: string, siteB: string, speaker: string, stand: string, cable: string, tape: string;

beforeAll(async () => {
  org = await makeOrg();
  siteA = await makeLocation(org.orgId, "Site A", "site");
  siteB = await makeLocation(org.orgId, "Site B", "site");
  speaker = await makeProduct(org.orgId, "Speaker", "bulk");
  stand = await makeProduct(org.orgId, "Stand", "bulk");
  cable = await makeProduct(org.orgId, "Cable", "bulk");
  tape = await makeProduct(org.orgId, "Gaffer tape", "consumable", { allowsDecimal: true });
  await intakeBulk(org.admin, { productId: speaker, homeLocationId: siteA, quantity: 4 });
  await intakeBulk(org.admin, { productId: stand, homeLocationId: siteA, quantity: 3 });
  await intakeBulk(org.admin, { productId: speaker, homeLocationId: siteB, quantity: 2 });
  await intakeBulk(org.admin, { productId: stand, homeLocationId: siteB, quantity: 2 });
  await intakeBulk(org.admin, { productId: cable, homeLocationId: siteA, quantity: 20 });
});

const lines = (eventId: string) =>
  sql<{ product_id: string; quantity: number; source_label: string; is_optional: boolean }[]>`
    SELECT product_id, quantity, source_label, is_optional FROM event_requirements WHERE event_id = ${eventId} ORDER BY product_id`;

describe("Kit builder", () => {
  it("creates kits, nests them, and blocks loops", async () => {
    const pa = await createKit(org.admin, { name: "PA", code: null, description: null, handlingInstructions: null });
    await addKitComponent(org.admin, { kitId: pa, productId: speaker, quantity: 2 });
    await addKitComponent(org.admin, { kitId: pa, productId: stand, quantity: 2 });
    const big = await createKit(org.admin, { name: "Big PA", code: null, description: null, handlingInstructions: null });
    await addKitComponent(org.admin, { kitId: big, childKitId: pa, quantity: 2 });
    await addKitComponent(org.admin, { kitId: big, productId: cable, quantity: 6, isOptional: true });
    await expect(addKitComponent(org.admin, { kitId: pa, childKitId: big, quantity: 1 })).rejects.toThrow(/loop/);
    await expect(addKitComponent(org.admin, { kitId: pa, childKitId: pa, quantity: 1 })).rejects.toThrow(/itself/);
    await expect(addKitComponent(org.admin, { kitId: pa, productId: speaker, quantity: 1.5 })).rejects.toThrow(/whole/);
    await expect(addKitComponent(org.admin, { kitId: pa, productId: speaker, quantity: 0 })).rejects.toThrow(/greater than zero/);
    // Decimal allowed for consumables marked allowsDecimal
    await addKitComponent(org.admin, { kitId: pa, productId: tape, quantity: 0.5, isOptional: true });
  });

  it("applies a nested kit as a snapshot that later kit edits do not change", async () => {
    const [{ id: big }] = await sql`SELECT id FROM kits WHERE organisation_id = ${org.orgId} AND name = 'Big PA'`;
    const ev = await makeEventAt(org.admin, "2027-03-01T09:00Z", "2027-03-01T17:00Z");
    await applyKit(org.admin, { eventId: ev, kitId: big, times: 1 });
    const before = await lines(ev);
    const q = (p: string) => Number(before.find((l) => l.product_id === p)?.quantity);
    expect(q(speaker)).toBe(4);
    expect(q(stand)).toBe(4);
    expect(q(cable)).toBe(6);
    expect(before.find((l) => l.product_id === cable)?.is_optional).toBe(true);

    const [c] = await sql`SELECT kc.id FROM kit_components kc JOIN kits k ON k.id = kc.kit_id
                          WHERE k.organisation_id = ${org.orgId} AND k.name = 'PA' AND kc.product_id = ${speaker}`;
    await updateKitComponent(org.admin, { componentId: c.id, quantity: 3, isOptional: false });
    expect((await lines(ev)).map((l) => Number(l.quantity))).toEqual(before.map((l) => Number(l.quantity)));
  });

  it("reorders, removes lines and enforces optimistic locking on edits", async () => {
    const k = await createKit(org.admin, { name: "Order test", code: null, description: null, handlingInstructions: null });
    const a = await addKitComponent(org.admin, { kitId: k, productId: speaker, quantity: 1 });
    const b = await addKitComponent(org.admin, { kitId: k, productId: stand, quantity: 1 });
    await moveKitComponent(org.admin, b, "up");
    const order = await sql`SELECT id FROM kit_components WHERE kit_id = ${k} ORDER BY sort_order`;
    expect(order.map((r) => r.id)).toEqual([b, a]);
    await removeKitComponent(org.admin, a);
    const [{ version }] = await sql`SELECT version FROM kits WHERE id = ${k}`;
    await updateKit(org.admin, k, version, { name: "Order test 2", code: null, description: null, handlingInstructions: null });
    await expect(
      updateKit(org.admin, k, version, { name: "Stale", code: null, description: null, handlingInstructions: null }),
    ).rejects.toThrow(/Someone else/);
  });

  it("copies kits with substitutes and blocks archiving a kit used inside another", async () => {
    const [{ id: pa }] = await sql`SELECT id FROM kits WHERE organisation_id = ${org.orgId} AND name = 'PA'`;
    const [c] = await sql`SELECT id FROM kit_components WHERE kit_id = ${pa} AND product_id = ${stand}`;
    await setSubstitute(org.admin, c.id, cable, true);
    await expect(setSubstitute(org.admin, c.id, stand, true)).rejects.toThrow(/own substitute/);
    const copy = await duplicateKit(org.admin, pa, "PA copy");
    const [{ n }] = await sql`SELECT count(*)::int AS n FROM kit_component_substitutes s JOIN kit_components kc ON kc.id = s.component_id WHERE kc.kit_id = ${copy}`;
    expect(n).toBe(1);
    await expect(setKitArchived(org.admin, pa, true)).rejects.toThrow(/inside/);
    await setKitArchived(org.admin, copy, true);
    await expect(addKitComponent(org.admin, { kitId: pa, childKitId: copy, quantity: 1 })).rejects.toThrow(/archived/);
  });

  it("works out how many complete kits are free, per site", async () => {
    const k = await createKit(org.admin, { name: "Pair", code: null, description: null, handlingInstructions: null });
    await addKitComponent(org.admin, { kitId: k, productId: speaker, quantity: 2 });
    await addKitComponent(org.admin, { kitId: k, productId: stand, quantity: 2 });
    const period = { start: new Date("2027-05-01T09:00Z"), end: new Date("2027-05-01T17:00Z") };
    const b = await kitBuildability(sql, org.admin, k, period);
    // Site A: 4 speakers, 3 stands → 1. Site B: 2 and 2 → 1. Overall 6 and 5 → 2.
    expect(b.overall).toBe(2);
    expect(Object.fromEntries(b.bySite.map((s) => [s.siteName, s.copies]))).toEqual({ "Site A": 1, "Site B": 1 });
  });
});

describe("Event templates", () => {
  it("builds a template of items and kits and applies it as a snapshot", async () => {
    const [{ id: pa }] = await sql`SELECT id FROM kits WHERE organisation_id = ${org.orgId} AND name = 'PA'`;
    const t = await createTemplate(org.admin, {
      name: "Sunday", eventType: "Service", description: null, defaultDurationMinutes: 90, defaultPrepMinutes: 60, defaultReturnMinutes: 30,
    });
    await addTemplateItem(org.admin, { templateId: t, kitId: pa, quantity: 1 });
    const item = await addTemplateItem(org.admin, { templateId: t, productId: cable, quantity: 4 });
    await expect(addTemplateItem(org.admin, { templateId: t, kitId: pa, quantity: 1.5 })).rejects.toThrow(/whole/);
    await expect(addTemplateItem(org.admin, { templateId: t, quantity: 1 })).rejects.toThrow(/either/);

    const ev = await makeEventAt(org.admin, "2027-04-01T09:00Z", "2027-04-01T12:00Z");
    await applyTemplate(org.admin, { eventId: ev, templateId: t });
    const snap = await lines(ev);
    await updateTemplateItem(org.admin, { itemId: item, quantity: 10 });
    expect((await lines(ev)).map((l) => Number(l.quantity))).toEqual(snap.map((l) => Number(l.quantity)));
    expect(Number(snap.find((l) => l.product_id === cable)?.quantity)).toBe(4);
  });

  it("rejects template time defaults that make no sense", async () => {
    await expect(
      createTemplate(org.admin, { name: "Bad", eventType: null, description: null, defaultDurationMinutes: 0, defaultPrepMinutes: 0, defaultReturnMinutes: 0 }),
    ).rejects.toThrow();
  });
});

describe("Accessories", () => {
  it("adds 'always add' accessories with the item and leaves suggestions to the user", async () => {
    await expect(setAccessory(org.admin, { productId: speaker, accessoryId: speaker, quantity: 1, mode: "auto" })).rejects.toThrow(/own accessory/);
    await setAccessory(org.admin, { productId: speaker, accessoryId: cable, quantity: 2, mode: "auto" });
    await setAccessory(org.admin, { productId: speaker, accessoryId: stand, quantity: 1, mode: "suggest" });
    const ev = await makeEventAt(org.admin, "2027-06-01T09:00Z", "2027-06-01T12:00Z");
    await addRequirement(org.admin, { eventId: ev, productId: speaker, quantity: 3 });
    const got = Object.fromEntries((await lines(ev)).map((l) => [l.product_id, Number(l.quantity)]));
    expect(got).toEqual({ [speaker]: 3, [cable]: 6 });
    await removeAccessory(org.admin, speaker, cable);
    const [{ n }] = await sql`SELECT count(*)::int AS n FROM product_accessories WHERE product_id = ${speaker}`;
    expect(n).toBe(1);
  });
});
