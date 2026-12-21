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

// On a phone: tick one line, then untick it. The tick must show what was saved, so check after a reload.
const pressed = () => page.$$eval('button[aria-pressed="true"]', (b) => b.length);
await page.setViewport({ width: 390, height: 844 });
const ticks = await page.$$('button[aria-pressed="false"]');
if (!ticks.length) fail("nothing to tick");
if (await ticks[0].evaluate((b) => b.getBoundingClientRect().width) < 44) fail("tick is too small for a thumb");
await ticks[0].click(); await settle(); await page.reload();
if ((await pressed()) !== 1) fail("tick did not pick the line");
await shot("pick-tab-phone", 390);
await page.$$eval("details", (d) => d.forEach((x) => { x.open = true; }));
await (await page.$('button[aria-pressed="true"]')).click(); await settle(); await page.reload();
if ((await pressed()) !== 0) fail("untick did not put the line back");
// The event itself moves on to "Preparing", so compare from the tabs down.
const kit = (t) => t.slice(t.indexOf("OverviewKit List"));
if (kit(await text()) !== kit(before)) fail("ticking and unticking left something changed");

// Pick everything, then send everything out.
await shot("pick-tab-before");
if (!(await clickButtonStarting("Pick everything left"))) fail("no bulk pick button");
await settle(); console.log("pick:", await statusText());
await page.reload();
if (!(await clickButtonStarting("Send out everything picked"))) fail("no bulk send button");
await settle(); console.log("dispatch:", await statusText());
await page.reload(); await shot("pick-tab-after");

// Operations workspace shows the event as out.
await page.goto(BASE + "/operations"); await shot("operations-out");
if (!(await text()).includes("Youth Weekend Away")) fail("event not shown as out");

// Return everything.
await page.goto(ev + "?tab=returns"); await shot("returns-before"); await shot("returns-phone", 390);
const outBefore = (await page.$$('button[aria-pressed="false"]')).length;
await (await page.$('button[aria-pressed="false"]')).click(); await settle(); await page.reload();
if ((await page.$$('button[aria-pressed="false"]')).length !== outBefore - 1) fail("tick did not record the return");
if (!(await clickButtonStarting("All back"))) fail("no All back button");
await settle(); console.log("return:", await statusText());
await page.reload(); await shot("returns-after");

await page.goto(BASE + "/operations"); await shot("operations-after");
console.log("console errors:", errors.length ? errors : "none");
if (errors.length) process.exitCode = 1;
await browser.close();
