import puppeteer from "puppeteer-core";
import { mkdirSync } from "node:fs";
// QR labels and scan page browser check against the demo data.
// Usage: BASE_URL=http://localhost:3000 CHROME_PATH=/usr/bin/google-chrome node tests/e2e/scan.mjs
const BASE = process.env.BASE_URL ?? "http://localhost:3000";
const out = process.env.SHOTS_DIR ?? "test-results/screens";
mkdirSync(out, { recursive: true });
const browser = await puppeteer.launch({ executablePath: process.env.CHROME_PATH ?? "/usr/bin/google-chrome", args: ["--no-sandbox"], headless: true });
const page = await browser.newPage();
const errors = [];
page.on("pageerror", (e) => errors.push(String(e)));
page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
const fail = (m) => { console.error("FAIL:", m); process.exitCode = 1; };
const text = () => page.$eval("main", (m) => m.textContent);
await page.setViewport({ width: 1366, height: 900 });

await page.goto(BASE + "/login");
await page.type("#email", "demo-volunteer@example.org");
await page.type("#password", "demo-password-123");
await Promise.all([page.waitForNavigation(), page.click("button[type=submit]")]);

// Asset labels for the first serialised product.
await page.goto(BASE + "/labels");
const productId = await page.$$eval("#product option", (os) => os[1]?.value);
await page.goto(`${BASE}/labels?kind=assets&product=${productId}`);
const n = await page.$$eval(".label svg", (s) => s.length);
console.log("asset labels:", n);
if (n < 1) fail("no QR labels rendered");
await page.emulateMediaType("print"); await page.screenshot({ path: `${out}/labels-print.png`, fullPage: true }); await page.emulateMediaType("screen");
const firstCode = await page.$eval(".label .font-mono", (e) => e.textContent);

// Scan by typing (as a handheld scanner would), then an unknown code.
await page.goto(BASE + "/scan");
await page.type("#c", firstCode);
await Promise.all([page.waitForNavigation(), page.keyboard.press("Enter")]);
await page.screenshot({ path: `${out}/scan-asset.png`, fullPage: true });
if (!(await text()).includes(`Asset ${firstCode}`)) fail("asset not found by scan");
await page.goto(BASE + "/scan?c=NOT-A-CODE");
if (!(await text()).includes("Not recognised")) fail("unknown code not reported");

// Location label then item: put-away mode banner.
const locHref = await (async () => { await page.goto(BASE + "/locations"); return page.$$eval('main a[href^="/locations/"]', (as) => as.at(-1)?.getAttribute("href")); })();
const locId = locHref.split("/").pop();
await page.goto(`${BASE}/scan?c=LOC:${locId}`);
if (!(await text()).includes("Putting away at")) fail("location scan did not start put-away mode");
await page.type("#c", firstCode);
await Promise.all([page.waitForNavigation(), page.keyboard.press("Enter")]);
if (!page.url().includes(`at=${locId}`)) fail("put-away location not kept between scans");
await page.screenshot({ path: `${out}/scan-putaway-mode.png`, fullPage: true });

console.log("console errors:", errors.length ? errors : "none");
if (errors.length) process.exitCode = 1;
await browser.close();
