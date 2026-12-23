import puppeteer from "puppeteer-core";
import { createServer } from "node:http";
import { mkdirSync } from "node:fs";
// Planning Center browser check against a local stand-in for Planning Center's Calendar API.
// Start the app with PLANNING_CENTER_API_URL=http://localhost:3199 and SETTINGS_ENCRYPTION_KEY set, then:
// BASE_URL=http://localhost:3000 CHROME_PATH=/usr/bin/google-chrome node tests/e2e/planning-center.mjs
const BASE = process.env.BASE_URL ?? "http://localhost:3000";
const out = process.env.SHOTS_DIR ?? "test-results/screens";
mkdirSync(out, { recursive: true });

const inDays = (d, h) => { const t = new Date(Date.now() + d * 86_400_000); t.setUTCHours(h, 0, 0, 0); return t.toISOString(); };
const instances = [
  { id: "501", event: "51", name: "Carol Service (PCO test)", starts: inDays(10, 18), ends: inDays(10, 20), location: "Ministry Centre" },
  { id: "502", event: "52", name: "Youth Night (PCO test)", starts: inDays(12, 19), ends: inDays(12, 21), location: "Ladycroft" },
];
const AUTH = "Basic " + Buffer.from("test-app:test-secret").toString("base64");
const server = createServer((req, res) => {
  if (req.headers.authorization !== AUTH) { res.writeHead(401); return res.end("{}"); }
  if (req.url.startsWith("/services/v2/service_types")) {
    res.writeHead(200, { "Content-Type": "application/json" });
    if (req.url.includes("/plans")) {
      const plan = { id: "801", type: "Plan", attributes: { title: "Sunday Morning (PCO test)" }, relationships: { plan_times: { data: [{ id: "pt1", type: "PlanTime" }] } } };
      const time = { id: "pt1", type: "PlanTime", attributes: { time_type: "service", starts_at: inDays(14, 10), ends_at: inDays(14, 12) } };
      return res.end(JSON.stringify({ data: /plans\/801/.test(req.url) ? plan : [plan], included: [time], links: {} }));
    }
    const st = { id: "61", type: "ServiceType", attributes: { name: "Sunday" } };
    return res.end(JSON.stringify({ data: /service_types\/61/.test(req.url) ? st : [st] }));
  }
  const one = /event_instances\/(\d+)/.exec(req.url);
  const list = one ? instances.filter((i) => i.id === one[1]) : instances;
  const data = list.map((i) => ({ id: i.id, type: "EventInstance", attributes: { starts_at: i.starts, ends_at: i.ends, location: i.location, all_day_event: false },
    relationships: { event: { data: { id: i.event, type: "Event" } } } }));
  res.writeHead(200, { "Content-Type": "application/json" });
  res.end(JSON.stringify({ data: one ? data[0] : data, included: list.map((i) => ({ id: i.event, type: "Event", attributes: { name: i.name, approval_status: "A" } })), links: {} }));
}).listen(3199);

const browser = await puppeteer.launch({ executablePath: process.env.CHROME_PATH ?? "/usr/bin/google-chrome", args: ["--no-sandbox"], headless: true });
const page = await browser.newPage();
const errors = [];
page.on("pageerror", (e) => errors.push(String(e)));
page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
const fail = (m) => { console.error("FAIL:", m); process.exitCode = 1; };
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const status = () => page.$$eval("[role=status],[role=alert]", (els) => els.map((e) => e.textContent.trim()).filter(Boolean).join(" | "));
const click = async (label) => { await page.$$eval("button", (bs, l) => bs.find((b) => b.textContent.trim() === l)?.click(), label); await wait(3000); };
await page.setViewport({ width: 1366, height: 900 });

await page.goto(BASE + "/login");
await page.type("#email", "demo-admin@example.org");
await page.type("#password", "demo-password-123");
await Promise.all([page.waitForNavigation(), page.click("button[type=submit]")]);

await page.goto(BASE + "/settings/planning-center");
if (await page.$("#pcoAppId")) {
  await page.type("#pcoAppId", "test-app");
  await page.type("#pcoSecret", "wrong");
  await click("Connect Planning Center");
  const bad = await status();
  console.log("wrong secret:", bad);
  if (!/didn't accept/.test(bad)) fail("wrong secret not refused");
  // The form clears itself after a failed attempt, so fill in both again.
  await page.reload();
  await page.type("#pcoAppId", "test-app");
  await page.type("#pcoSecret", "test-secret");
  await click("Connect Planning Center");
  console.log("connect:", await status());
}
await page.goto(BASE + "/events/planning-center");
const names = await page.$$eval("input[name=ids]", (is) => is.map((i) => i.closest("label").textContent));
console.log("listed:", names.length);
if (!names.some((n) => n.includes("Carol Service (PCO test)"))) fail("Planning Center events not listed");
if (!names.some((n) => n.includes("Sunday: Sunday Morning (PCO test)"))) fail("Services plan not listed");
await page.$$eval("input[name=ids]", (is) => is.filter((i) => /Carol Service|Sunday Morning/.test(i.closest("label").textContent)).forEach((i) => i.click()));
await page.screenshot({ path: `${out}/pco-import.png`, fullPage: true });
await click("Import ticked events");
console.log("import:", await status());
await page.reload();
const txt = await page.$eval("main", (m) => m.textContent);
if (!/Already imported \(2\)/.test(txt)) fail("imported event not shown as imported");

// Change it "in Planning Center", see the warning, apply it.
instances[0].starts = inDays(10, 17);
await page.reload();
if (!/Changed in Planning Center: start time changed/.test(await page.$eval("main", (m) => m.textContent))) fail("change not flagged");
await click("Update from Planning Center");
console.log("update:", await status());
await page.reload();
if (/Changed in Planning Center/.test(await page.$eval("main", (m) => m.textContent))) fail("change still flagged after update");
await page.screenshot({ path: `${out}/pco-imported.png`, fullPage: true });

// Clean up the demo data: cancel isn't needed; disconnect.
await page.goto(BASE + "/settings/planning-center");
await click("Disconnect");
console.log("disconnect:", await status());
console.log("console errors:", errors.length ? errors : "none");
if (errors.length) process.exitCode = 1;
await browser.close();
server.close();
