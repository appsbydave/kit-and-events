import puppeteer from "puppeteer-core";
import { mkdirSync } from "node:fs";
// Stocktake browser check: start a count, enter counts with one difference, submit and reconcile it on the demo data.
// Usage: BASE_URL=http://localhost:3000 CHROME_PATH=/usr/bin/google-chrome node tests/e2e/stocktakes.mjs
const BASE = process.env.BASE_URL ?? "http://localhost:3000";
const out = process.env.SHOTS_DIR ?? "test-results/screens";
mkdirSync(out, { recursive: true });
const browser = await puppeteer.launch({ executablePath: process.env.CHROME_PATH ?? "/usr/bin/google-chrome", args: ["--no-sandbox"], headless: true });
const page = await browser.newPage();
const errors = [];
page.on("pageerror", (e) => errors.push(String(e)));
page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
const fail = (m) => { console.error("FAIL:", m); process.exitCode = 1; };
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const status = () => page.$$eval("[role=status]", (els) => els.map((e) => e.textContent.trim()).filter(Boolean).join(" | "));
const click = async (label) => { await page.$$eval("button", (bs, l) => bs.find((b) => b.textContent.trim() === l)?.click(), label); await wait(2500); };
await page.setViewport({ width: 1366, height: 900 });

await page.goto(BASE + "/login");
await page.type("#email", "demo-admin@example.org");
await page.type("#password", "demo-password-123");
await Promise.all([page.waitForNavigation(), page.click("button[type=submit]")]);

// Start a stocktake at the first location that has stock on its shelves.
await page.goto(BASE + "/stocktakes");
const locs = await page.$$eval("#locationId option", (os) => os.map((o) => o.value).filter(Boolean));
let started = false;
for (const loc of locs) {
  await page.goto(BASE + "/stocktakes");
  await page.select("#locationId", loc);
  await click("Start counting");
  await wait(1000);
  if (!/\/stocktakes\/[0-9a-f-]{36}/.test(page.url())) continue;
  if ((await page.$$("input[name^=count_], select[name^=count_]")).length) { started = true; break; }
  await click("Cancel this stocktake");
}
if (!started) { fail("couldn't start a stocktake with lines"); await browser.close(); process.exit(1); }
console.log("started:", page.url());
await page.screenshot({ path: `${out}/stocktake-count.png`, fullPage: true });

// Count everything as expected, except the first bulk line which is one short.
const fields = await page.$$eval("input[name^=count_], select[name^=count_]", (els) =>
  els.map((e) => ({ name: e.name, tag: e.tagName, expected: e.closest("tr").querySelector("td.num").textContent })));
let diffDone = false;
for (const f of fields) {
  if (f.tag === "SELECT") { await page.select(`select[name="${f.name}"]`, "1"); continue; }
  const exp = parseFloat(f.expected) || 0;
  const val = !diffDone && exp >= 1 ? exp - 1 : exp;
  if (val !== exp) diffDone = true;
  await page.type(`input[name="${f.name}"]`, String(val));
}
await click("Save and submit for checking");
console.log("submit:", await status());
await page.reload();
const txt1 = await page.$eval("main", (m) => m.textContent);
if (!/Waiting for reconciliation|Reconciled/.test(txt1)) fail("not submitted");
if (diffDone) {
  if (!/Differences/.test(txt1)) fail("difference not shown");
  await page.type("input[name=note]", "Browser check: one short");
  await click("Record decision");
  console.log("reconcile:", await status());
  await page.reload();
}
await page.screenshot({ path: `${out}/stocktake-done.png`, fullPage: true });
const txt2 = await page.$eval("main", (m) => m.textContent);
if (!/Reconciled/.test(txt2)) fail("stocktake not reconciled");
console.log("console errors:", errors.length ? errors : "none");
if (errors.length) process.exitCode = 1;
await browser.close();
