import puppeteer from "puppeteer-core";
import { mkdirSync } from "node:fs";
// Reports browser check: open every report on the demo data, change a date range, and download a CSV.
// Usage: BASE_URL=http://localhost:3000 CHROME_PATH=/usr/bin/google-chrome node tests/e2e/reports.mjs
const BASE = process.env.BASE_URL ?? "http://localhost:3000";
const out = process.env.SHOTS_DIR ?? "test-results/screens";
mkdirSync(out, { recursive: true });
const browser = await puppeteer.launch({ executablePath: process.env.CHROME_PATH ?? "/usr/bin/google-chrome", args: ["--no-sandbox"], headless: true });
const page = await browser.newPage();
const errors = [];
page.on("pageerror", (e) => errors.push(String(e)));
page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
const fail = (m) => { console.error("FAIL:", m); process.exitCode = 1; };
await page.setViewport({ width: 1366, height: 900 });

await page.goto(BASE + "/login");
await page.type("#email", "demo-admin@example.org");
await page.type("#password", "demo-password-123");
await Promise.all([page.waitForNavigation(), page.click("button[type=submit]")]);

await page.goto(BASE + "/reports");
const links = await page.$$eval("main a[href^='/reports/']", (as) => as.map((a) => a.getAttribute("href")));
if (links.length < 12) fail(`expected 12 reports, saw ${links.length}`);
for (const href of links) {
  const res = await page.goto(BASE + href);
  const title = await page.$eval("h1", (h) => h.textContent);
  const rows = await page.$$eval("main tbody tr", (r) => r.length);
  console.log(`${res.status()} ${title}: ${rows} row(s)`);
  if (res.status() !== 200) fail(`${href} returned ${res.status()}`);
}
await page.goto(BASE + "/reports/availability");
await page.$eval("input[name=from]", (i) => { i.value = "2026-01-01"; });
await page.$eval("input[name=to]", (i) => { i.value = "2027-12-31"; });
await Promise.all([page.waitForNavigation(), page.click("form button[type=submit]")]);
if (!page.url().includes("from=2026-01-01")) fail("date range not applied");
await page.screenshot({ path: `${out}/report-availability.png`, fullPage: true });
const csv = await page.evaluate(async (u) => { const r = await fetch(u); return { status: r.status, type: r.headers.get("content-type"), text: await r.text() }; },
  BASE + "/api/report/availability?from=2026-01-01&to=2027-12-31");
if (csv.status !== 200 || !/text\/csv/.test(csv.type) || !csv.text.startsWith("Equipment,")) fail("CSV download failed");
console.log("csv lines:", csv.text.trim().split("\n").length);
console.log("console errors:", errors.length ? errors : "none");
if (errors.length) process.exitCode = 1;
await browser.close();
