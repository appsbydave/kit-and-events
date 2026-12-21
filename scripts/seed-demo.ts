/**
 * OPTIONAL demonstration data. Creates a separate organisation flagged
 * is_demo = true (shown with a banner in the app). It never touches a real
 * organisation's data. All names are invented examples.
 *
 *   npm run db:seed-demo            # create (refuses if the demo org already exists)
 *   npm run db:seed-demo -- --reset # not supported: demo data is append-only like everything else;
 *                                   # drop and recreate the database instead for a clean demo.
 */
import "dotenv/config";
import bcrypt from "bcryptjs";
import { sql } from "@/server/db";
import { applyKit, confirmEvent, createEvent } from "@/server/services/events";
import { intakeAsset, intakeBulk, type Actor } from "@/server/services/inventory";

const PASSWORD = "demo-password-123";

async function main() {
  const [exists] = await sql`SELECT id FROM organisations WHERE is_demo LIMIT 1`;
  if (exists) {
    console.log("Demo organisation already exists; nothing to do.");
    return;
  }
  const [org] = await sql<{ id: string }[]>`INSERT INTO organisations (name, is_demo) VALUES ('Demo Church (sample data)', true) RETURNING id`;
  const hash = await bcrypt.hash(PASSWORD, 12);
  const users: Record<string, Actor> = {};
  for (const [role, name] of [["admin", "Demo Admin"], ["event_manager", "Demo Event Manager"], ["storekeeper", "Demo Storekeeper"], ["volunteer", "Demo Volunteer"], ["read_only", "Demo Viewer"]]) {
    const email = `demo-${role.replace("_", "-")}@example.org`;
    const [u] = await sql<{ id: string }[]>`INSERT INTO users (organisation_id, email, display_name, password_hash) VALUES (${org.id}, ${email}, ${name}, ${hash}) RETURNING id`;
    await sql`INSERT INTO user_roles (user_id, role) VALUES (${u.id}, ${role})`;
    users[role] = { id: u.id, organisationId: org.id };
  }
  const admin = users.admin;

  const loc = async (name: string, type: string, parent: string | null, sort = 0, code?: string) => {
    const [l] = await sql<{ id: string }[]>`INSERT INTO locations (organisation_id, parent_id, name, type, sort_order, code)
      VALUES (${org.id}, ${parent}, ${name}, ${type}::location_type, ${sort}, ${code ?? null}) RETURNING id`;
    return l.id;
  };
  const balerno = await loc("Balerno", "site", null, 1);
  const bMain = await loc("Main storage building", "building", balerno, 1);
  const avStore = await loc("AV store", "room", bMain, 1);
  const cupA = await loc("Cupboard A", "cupboard", avStore, 1, "BAL-AV-A");
  const shelf1 = await loc("Shelf 1", "shelf", cupA, 1, "BAL-AV-A1");
  const shelf2 = await loc("Shelf 2", "shelf", cupA, 2, "BAL-AV-A2");
  const cableBox = await loc("Cable box 04", "container", shelf2, 1, "BAL-CB04");
  const rack3 = await loc("Rack 3", "rack", bMain, 2, "BAL-R3");
  const furniture = await loc("Hall store", "room", bMain, 3, "BAL-HALL");
  await loc("Goods in", "receiving_area", bMain, 9, "BAL-IN");
  await loc("Repair shelf", "quarantine", bMain, 10, "BAL-QA");
  const livingston = await loc("Livingston", "site", null, 2);
  const lChurch = await loc("Church building", "building", livingston, 1);
  const techStore = await loc("Technical store", "room", lChurch, 1, "LIV-TECH");
  const rack01 = await loc("Equipment rack 01", "rack", techStore, 1, "LIV-R01");
  const resources = await loc("Resources cupboard", "cupboard", lChurch, 2, "LIV-RES");
  const mobile = await loc("Mobile storage", "site", null, 3);
  await loc("Van 01", "vehicle", mobile, 1, "VAN01");

  const cat = async (name: string) => (await sql<{ id: string }[]>`INSERT INTO categories (organisation_id, name) VALUES (${org.id}, ${name}) RETURNING id`)[0].id;
  const cats: Record<string, string> = {};
  for (const c of ["Audio", "Microphones", "Cabling", "Stands", "Projection", "IT", "Power", "Furniture", "Games", "Consumables"]) cats[c] = await cat(c);

  const prod = async (name: string, code: string, tracking: "serialised" | "bulk" | "consumable", category: string, extra: { minStock?: number; unit?: string; handling?: string } = {}) =>
    (await sql<{ id: string }[]>`INSERT INTO products (organisation_id, name, code, tracking_type, category_id, unit, min_stock, handling_instructions, is_demo)
      VALUES (${org.id}, ${name}, ${code}, ${tracking}, ${cats[category]}, ${extra.unit ?? "each"}, ${extra.minStock ?? null}, ${extra.handling ?? null}, true) RETURNING id`)[0].id;

  const speaker = await prod("Active speaker 12\"", "AUD-SPK12", "serialised", "Audio", { handling: "Two-person lift" });
  const mixer = await prod("Compact mixing desk", "AUD-MIX", "serialised", "Audio");
  const sm58 = await prod("Dynamic vocal microphone", "MIC-DYN", "serialised", "Microphones");
  const projector = await prod("Projector 4000 lm", "PRJ-4K", "serialised", "Projection");
  const laptop = await prod("Presentation laptop", "IT-LAP", "serialised", "IT");
  const xlr5 = await prod("XLR cable 5 m", "CAB-XLR5", "bulk", "Cabling");
  const xlr10 = await prod("XLR cable 10 m", "CAB-XLR10", "bulk", "Cabling");
  const iec = await prod("IEC mains lead", "PWR-IEC", "bulk", "Power");
  const reel = await prod("Extension reel 25 m", "PWR-REEL", "bulk", "Power");
  const spkStand = await prod("Speaker stand", "STD-SPK", "bulk", "Stands");
  const micStand = await prod("Microphone stand (boom)", "STD-MIC", "bulk", "Stands");
  const hdmi = await prod("HDMI cable 5 m", "CAB-HDMI5", "bulk", "Cabling");
  const chair = await prod("Stacking chair", "FUR-CHAIR", "bulk", "Furniture");
  const table = await prod("Folding table 6 ft", "FUR-TBL6", "bulk", "Furniture");
  const games = await prod("Games box", "GAM-BOX", "bulk", "Games");
  const aa = await prod("AA batteries", "CON-AA", "consumable", "Consumables", { minStock: 24, unit: "battery" });
  const gaffer = await prod("Gaffer tape (black)", "CON-GAF", "consumable", "Consumables", { minStock: 4, unit: "roll" });

  for (let i = 1; i <= 4; i++) await intakeAsset(admin, { productId: speaker, assetCode: `SPK-0${i}`, homeLocationId: i <= 2 ? shelf1 : rack01, isDemo: true, reason: "Demo data" });
  for (let i = 1; i <= 2; i++) await intakeAsset(admin, { productId: mixer, assetCode: `MIX-0${i}`, homeLocationId: i === 1 ? shelf1 : rack01, isDemo: true, reason: "Demo data" });
  for (let i = 1; i <= 6; i++) await intakeAsset(admin, { productId: sm58, assetCode: `MIC-0${i}`, homeLocationId: i <= 4 ? shelf2 : rack01, isDemo: true, reason: "Demo data" });
  await intakeAsset(admin, { productId: projector, assetCode: "PRJ-01", homeLocationId: shelf1, isDemo: true, reason: "Demo data" });
  await intakeAsset(admin, { productId: laptop, assetCode: "LAP-01", homeLocationId: shelf1, isDemo: true, reason: "Demo data" });
  const bulk: [string, string, number][] = [
    [xlr5, cableBox, 20], [xlr5, rack01, 10], [xlr10, cableBox, 8], [iec, cableBox, 12], [reel, rack3, 4], [reel, rack01, 2],
    [spkStand, rack3, 4], [micStand, rack3, 8], [micStand, rack01, 4], [hdmi, cableBox, 4], [chair, furniture, 120], [table, furniture, 16],
    [games, resources, 3], [aa, shelf2, 40], [gaffer, rack3, 6],
  ];
  for (const [p, l, q] of bulk) await intakeBulk(admin, { productId: p, homeLocationId: l, quantity: q, reason: "Demo data" });

  const kit = async (name: string, comps: [string, number][]) => {
    const [k] = await sql<{ id: string }[]>`INSERT INTO kits (organisation_id, name, is_demo) VALUES (${org.id}, ${name}, true) RETURNING id`;
    let i = 0;
    for (const [p, q] of comps) await sql`INSERT INTO kit_components (kit_id, product_id, quantity, sort_order) VALUES (${k.id}, ${p}, ${q}, ${i++})`;
    return k.id;
  };
  const smallPa = await kit("Small PA System", [[speaker, 2], [spkStand, 2], [mixer, 1], [sm58, 2], [micStand, 2], [xlr5, 4], [xlr10, 2], [iec, 2], [reel, 1]]);
  const projKit = await kit("Projection kit", [[projector, 1], [laptop, 1], [hdmi, 2], [reel, 1]]);
  await sql`INSERT INTO product_accessories (product_id, accessory_id, quantity, mode) VALUES (${speaker}, ${iec}, 1, 'auto'), (${sm58}, ${xlr5}, 1, 'suggest')`;

  const [tpl] = await sql<{ id: string }[]>`INSERT INTO event_templates (organisation_id, name, event_type, default_duration_minutes, default_prep_minutes, default_return_minutes, is_demo) VALUES (${org.id}, 'Youth Group', 'Youth group', 120, 60, 60, true) RETURNING id`;
  await sql`INSERT INTO event_template_items (template_id, kit_id, quantity, sort_order) VALUES (${tpl.id}, ${projKit}, 1, 1)`;
  await sql`INSERT INTO event_template_items (template_id, product_id, quantity, sort_order) VALUES (${tpl.id}, ${games}, 2, 2), (${tpl.id}, ${chair}, 30, 3), (${tpl.id}, ${table}, 4, 4)`;

  // Two upcoming demo events relative to today.
  const day = (n: number, h: number) => { const d = new Date(); d.setUTCDate(d.getUTCDate() + n); d.setUTCHours(h, 0, 0, 0); return d; };
  const youth = await createEvent(users.event_manager, {
    name: "Youth Weekend Away (demo)", eventType: "Residential", siteId: balerno, venue: "Example outdoor centre",
    prepStart: day(4, 9), dispatchAt: day(5, 16), startAt: day(5, 18), endAt: day(7, 15), returnDue: day(8, 12), turnaroundMinutes: 120, isDemo: true,
  });
  await applyKit(users.event_manager, { eventId: youth, kitId: smallPa, times: 1 });
  await confirmEvent(users.event_manager, youth);
  const service = await createEvent(users.event_manager, {
    name: "Sunday Morning Service (demo)", eventType: "Sunday service", siteId: livingston, venue: "Livingston church hall",
    prepStart: day(6, 8), startAt: day(6, 10), endAt: day(6, 12), returnDue: day(6, 13), turnaroundMinutes: 30, isDemo: true,
  });
  await applyKit(users.event_manager, { eventId: service, kitId: smallPa, times: 2 });

  console.log("Demo organisation created. Sign in with any of:");
  for (const r of Object.keys(users)) console.log(`  demo-${r.replace("_", "-")}@example.org  /  ${PASSWORD}`);
}

main()
  .then(() => sql.end())
  .catch(async (e) => { console.error(e); await sql.end(); process.exit(1); });
