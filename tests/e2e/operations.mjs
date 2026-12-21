import puppeteer from "puppeteer-core";
import { mkdirSync } from "node:fs";
// Phase 3 browser check: print pages, pick, dispatch, return and the Operations workspace.
// Needs a confirmed event with reservations (the demo "Youth Weekend Away").
// Usage: BASE_URL=http://localhost:3000 CHROME_PATH=/usr/bin/google-chrome node tests/e2e/operations.mjs
const BASE = process.env.BASE_URL ?? "http://localhost:3000";
const out = process.env.SHOTS_DIR ?? "test-results/screens";
mkdirSync(out, { recursive: true });
const browser = await puppeteer.launch({ executablePath: process.env.CHROME_PATH ?? "/usr/bin/google-chrome", args: ["--no-sandbox"], headless: true });
const page = await browser.newPage();
const errors = [];
page.on("pageerror", (e) => errors.push(String(e)));
page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
const shot = async (n, w = 1366) => { await page.setViewport({ width: w, height: 900 }); await page.screenshot({ path: `${out}/${n}.png`, fullPage: true }); };
const statusText = async () => page.$$eval("[role=status]", (els) => els.map((e) => e.textContent.trim()).filter(Boolean).join(" | "));
const fail = (m) => { console.error("FAIL:", m); process.exitCode = 1; };
const text = () => page.$eval("main", (m) => m.textContent);
const clickButtonStarting = async (prefix) => {
  for (const b of await page.$$("button")) if ((await b.evaluate((x) => x.textContent.trim())).startsWith(prefix)) { await b.click(); return true; }
  return false;
};
const settle = () => new Promise((r) => setTimeout(r, 2000));

await page.goto(BASE + "/login");
await page.type("#email", "demo-admin@example.org");
await page.type("#password", "demo-password-123");
await Promise.all([page.waitForNavigation(), page.click("button[type=submit]")]);

await page.goto(BASE + "/events");
const evHref = await page.$$eval('main a[href^="/events/"]', (as) => as.find((a) => a.textContent.includes("Youth Weekend Away"))?.getAttribute("href"));
if (!evHref) throw new Error("demo event not found");
const ev = BASE + evHref.split("?")[0];

// Print pages are read-only.
await page.goto(ev + "?tab=pick");
const before = await text();
await page.goto(ev + "/print/pick-list"); await shot("print-pick-list");
if (!(await text()).includes("Pick list:")) fail("pick list header missing");
await page.emulateMediaType("print"); await shot("print-pick-list-print"); await page.emulateMediaType("screen");
await page.goto(ev + "/print/kit-list"); await shot("print-kit-list");
if (!(await text()).includes("Kit list:")) fail("kit list header missing");
await page.goto(ev + "?tab=pick");
if ((await text()) !== before) fail("printing changed the pick tab");

// Pick everything, then dispatch everything.
await shot("pick-tab-before");
if (!(await clickButtonStarting("Pick everything left"))) fail("no bulk pick button");
await settle(); console.log("pick:", await statusText());
await page.reload();
if (!(await clickButtonStarting("Dispatch everything picked"))) fail("no bulk dispatch button");
await settle(); console.log("dispatch:", await statusText());
await page.reload(); await shot("pick-tab-after");

// Operations workspace shows the event as out.
await page.goto(BASE + "/operations"); await shot("operations-out");
if (!(await text()).includes("Youth Weekend Away")) fail("event not shown as out");

// Return everything.
await page.goto(ev + "?tab=returns"); await shot("returns-before");
if (!(await clickButtonStarting("All back"))) fail("no All back button");
await settle(); console.log("return:", await statusText());
await page.reload(); await shot("returns-after");

await page.goto(BASE + "/operations"); await shot("operations-after");
console.log("console errors:", errors.length ? errors : "none");
if (errors.length) process.exitCode = 1;
await browser.close();
