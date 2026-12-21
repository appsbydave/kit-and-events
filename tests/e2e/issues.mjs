import puppeteer from "puppeteer-core";
import { mkdirSync } from "node:fs";
// Issues & Maintenance browser check: report from inventory, work the issue, return it to service.
// Usage: BASE_URL=http://localhost:3000 CHROME_PATH=/usr/bin/google-chrome node tests/e2e/issues.mjs
const BASE = process.env.BASE_URL ?? "http://localhost:3000";
const out = process.env.SHOTS_DIR ?? "test-results/screens";
mkdirSync(out, { recursive: true });
const browser = await puppeteer.launch({ executablePath: process.env.CHROME_PATH ?? "/usr/bin/google-chrome", args: ["--no-sandbox"], headless: true });
const page = await browser.newPage();
const errors = [];
page.on("pageerror", (e) => errors.push(String(e)));
page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
const shot = async (n, w = 1366) => { await page.setViewport({ width: w, height: 900 }); await page.screenshot({ path: `${out}/${n}.png`, fullPage: true }); };
const fail = (m) => { console.error("FAIL:", m); process.exitCode = 1; };
const text = () => page.$eval("main", (m) => m.textContent);
const statusText = async () => page.$$eval("[role=status]", (els) => els.map((e) => e.textContent.trim()).filter(Boolean).join(" | "));
const clickButton = async (label) => {
  for (const b of await page.$$("button")) if ((await b.evaluate((x) => x.textContent.trim())) === label) { await b.click(); return; }
  throw new Error("No button " + label);
};
const settle = () => new Promise((r) => setTimeout(r, 2000));

await page.goto(BASE + "/login");
await page.type("#email", "demo-admin@example.org");
await page.type("#password", "demo-password-123");
await Promise.all([page.waitForNavigation(), page.click("button[type=submit]")]);

// Find a serialised product with an asset in store.
await page.goto(BASE + "/inventory?q=mixing");
const href = await page.$$eval('main a[href^="/inventory/"]', (as) => as.find((a) => /mixing/i.test(a.textContent))?.getAttribute("href"));
if (!href) throw new Error("mixing desk not found");
await page.goto(BASE + href);
await page.select("#kind", "faulty");
await page.type("#description", "Channel 3 crackles");
await Promise.all([page.waitForNavigation(), clickButton("Report problem")]);
await shot("issue-detail");
if (!/IS-\d+/.test(await text())) fail("did not land on the issue page");
if (!(await text()).includes("quarantined at")) fail("not taken out of service");
const issueUrl = page.url();

await page.select("#status", "in_repair");
await clickButton("Save"); await settle();
console.log("update:", await statusText());

await page.goto(BASE + "/issues"); await shot("issues-list");
if (!(await text()).includes("Channel 3 crackles")) fail("issue not in open list");

await page.goto(issueUrl);
await page.select("#outcome", "repaired");
await page.type("#notes", "Fader replaced");
await clickButton("Close issue"); await settle();
console.log("resolve:", await statusText());
await page.reload(); await shot("issue-resolved");
if (!(await text()).includes("Resolved")) fail("issue not resolved");

await page.goto(BASE + href); await shot("product-with-issues");
if (!/Issues & maintenance \(\d+ open\)/.test(await text()) || !(await text()).includes("Channel 3 crackles")) fail("product page does not list issues");

console.log("console errors:", errors.length ? errors : "none");
if (errors.length) process.exitCode = 1;
await browser.close();
