import puppeteer from "puppeteer-core";
import { mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
// Import & export browser check (spec Test 24 through the UI, and export permissions).
// Usage: BASE_URL=http://localhost:3000 CHROME_PATH=/usr/bin/google-chrome node tests/e2e/data.mjs
const BASE = process.env.BASE_URL ?? "http://localhost:3000";
const out = process.env.SHOTS_DIR ?? "test-results/screens";
mkdirSync(out, { recursive: true });
const browser = await puppeteer.launch({ executablePath: process.env.CHROME_PATH ?? "/usr/bin/google-chrome", args: ["--no-sandbox"], headless: true });
const errors = [];
const fail = (m) => { console.error("FAIL:", m); process.exitCode = 1; };
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

async function login(email) {
  const ctx = await browser.createBrowserContext();
  const page = await ctx.newPage();
  page.on("pageerror", (e) => errors.push(String(e)));
  page.on("console", (m) => { if (m.type() === "error" && !/403|401/.test(m.text())) errors.push(m.text()); });
  await page.goto(BASE + "/login");
  await page.type("#email", email);
  await page.type("#password", "demo-password-123");
  await Promise.all([page.waitForNavigation(), page.click("button[type=submit]")]);
  return page;
}

const page = await login("demo-admin@example.org");
await page.setViewport({ width: 1366, height: 900 });
await page.goto(BASE + "/data");
const stamp = Date.now().toString().slice(-6);
const file = join(tmpdir(), `locations-${stamp}.csv`);
writeFileSync(file, `Location path,Type\nE2E Site ${stamp},site\nE2E Site ${stamp} > Store,room\nE2E Site ${stamp} > Missing > Shelf,shelf\n`);
const input = await page.$("#importFile");
await input.uploadFile(file);
await wait(2500);
await page.screenshot({ path: `${out}/import-preview.png`, fullPage: true });
const body = () => page.$eval("main", (m) => m.textContent);
if (!/2 new, 0 to update, 0 to skip, 1 with errors/.test(await body())) fail("preview counts wrong: " + (await body()).slice(0, 400));
const disabled = await page.$$eval("button", (bs) => bs.find((b) => /^Import \d/.test(b.textContent))?.disabled);
if (!disabled) fail("import allowed while errors exist and skip not ticked");
await page.click('input[type=checkbox]');
await page.$$eval("button", (bs) => bs.find((b) => /^Import \d/.test(b.textContent))?.click());
await wait(2500);
await page.screenshot({ path: `${out}/import-done.png`, fullPage: true });
if (!/Import finished: 2 created/.test(await body())) fail("import result not shown");

const csv = await page.evaluate(async () => { const r = await fetch("/api/export/locations"); return [r.status, await r.text()]; });
if (csv[0] !== 200 || !csv[1].includes(`E2E Site ${stamp} > Store`)) fail("export missing imported location");

const vol = await login("demo-volunteer@example.org");
const denied = await vol.evaluate(async () => (await fetch("/api/export/movements")).status);
if (denied !== 403) fail("volunteer could export: " + denied);
await vol.goto(BASE + "/data");
if (!(await vol.$eval("main", (m) => m.textContent)).includes("don't have permission")) fail("volunteer sees import/export");

console.log("console errors:", errors.length ? errors : "none");
if (errors.length) process.exitCode = 1;
await browser.close();
