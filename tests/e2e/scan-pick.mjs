import puppeteer from "puppeteer-core";
import { mkdirSync } from "node:fs";
// Scanning on an event's Pick & Dispatch tab: a typed/handheld scan, and a camera scan (with a stand-in detector).
// Needs fresh demo data (the "Youth Weekend Away" event with nothing picked).
// Usage: BASE_URL=http://localhost:3000 CHROME_PATH=/usr/bin/google-chrome node tests/e2e/scan-pick.mjs
const BASE = process.env.BASE_URL ?? "http://localhost:3000";
const out = process.env.SHOTS_DIR ?? "test-results/screens";
mkdirSync(out, { recursive: true });
const browser = await puppeteer.launch({ executablePath: process.env.CHROME_PATH ?? "/usr/bin/google-chrome", args: ["--no-sandbox"], headless: true });
const page = await browser.newPage();
const errors = [];
page.on("pageerror", (e) => errors.push(String(e)));
page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
const fail = (m) => { console.error("FAIL:", m); process.exitCode = 1; };
const log = () => page.$$eval("ul[aria-live] li", (l) => l.map((x) => x.textContent.trim()));
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
// Camera stand-in: the detector "sees" whatever window.__code holds, once.
await page.evaluateOnNewDocument(() => {
  window.BarcodeDetector = class { async detect() { const c = window.__code; window.__code = null; return c ? [{ rawValue: c }] : []; } };
  navigator.mediaDevices.getUserMedia = async () => new MediaStream();
  HTMLMediaElement.prototype.play = async () => {};
});
await page.setViewport({ width: 390, height: 844 });
await page.goto(BASE + "/login");
await page.type("#email", "demo-admin@example.org");
await page.type("#password", "demo-password-123");
await Promise.all([page.waitForNavigation(), page.click("button[type=submit]")]);
await page.goto(BASE + "/events");
const evHref = await page.$$eval('main a[href^="/events/"]', (as) => as.find((a) => a.textContent.includes("Youth Weekend Away"))?.getAttribute("href"));
const ev = BASE + evHref.split("?")[0];
await page.goto(ev + "?tab=pick");

// Handheld scanner: types the label link and presses Enter.
await page.type("#scan-pick", `${BASE}/scan?c=CAB-XLR5`);
await page.keyboard.press("Enter");
await page.waitForFunction(() => document.querySelector("ul[aria-live] li"), { timeout: 15000 });
let l = await log();
console.log("typed:", l[0]);
if (!/Picked 4 .*XLR/.test(l[0] ?? "")) fail("box label did not pick the cables");
await wait(500);
if (await page.$eval("#scan-pick", (e) => document.activeElement === e) === false) fail("scan box lost focus");

// Same box again: refused, nothing changes.
await page.type("#scan-pick", "CAB-XLR5"); await page.keyboard.press("Enter");
await page.waitForFunction(() => document.querySelectorAll("ul[aria-live] li").length >= 2, { timeout: 15000 });
l = await log(); console.log("again:", l[0]);
if (!/already picked/.test(l[0])) fail("second scan not refused");

// Camera: an asset tag.
for (const b of await page.$$("button")) if ((await b.evaluate((x) => x.textContent.trim())) === "Scan with camera") { await b.click(); break; }
await wait(300);
await page.evaluate(() => { window.__code = "MIC-01"; });
await page.waitForFunction(() => document.querySelectorAll("ul[aria-live] li").length >= 3, { timeout: 15000 });
l = await log(); console.log("camera:", l[0]);
if (!/Picked .*MIC-01/.test(l[0])) fail("camera scan did not pick the mic");
await page.screenshot({ path: `${out}/scan-pick-phone.png`, fullPage: true });

// The tick list agrees after a reload, and nothing was sent out.
await page.goto(ev + "?tab=pick");
const main = await page.$eval("main", (m) => m.textContent);
if (!/Send out everything picked \(2 lines\)/.test(main)) fail("expected 2 picked lines waiting to be sent out");
console.log("console errors:", errors.length ? errors : "none");
if (errors.length) process.exitCode = 1;
await browser.close();
