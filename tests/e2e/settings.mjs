import puppeteer from "puppeteer-core";
import { mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
// Branding and help browser check: change the app name, upload a logo, see both in the top bar, then restore; open each guide.
// Usage: BASE_URL=http://localhost:3000 CHROME_PATH=/usr/bin/google-chrome node tests/e2e/settings.mjs
const BASE = process.env.BASE_URL ?? "http://localhost:3000";
const out = process.env.SHOTS_DIR ?? "test-results/screens";
mkdirSync(out, { recursive: true });
// A 1×1 PNG.
const png = join(tmpdir(), "kit-logo-test.png");
writeFileSync(png, Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64"));
const browser = await puppeteer.launch({ executablePath: process.env.CHROME_PATH ?? "/usr/bin/google-chrome", args: ["--no-sandbox"], headless: true });
const page = await browser.newPage();
const errors = [];
page.on("pageerror", (e) => errors.push(String(e)));
page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
const fail = (m) => { console.error("FAIL:", m); process.exitCode = 1; };
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const status = () => page.$$eval("[role=status]", (els) => els.map((e) => e.textContent.trim()).filter(Boolean).join(" | "));
await page.setViewport({ width: 1366, height: 900 });

await page.goto(BASE + "/login");
await page.type("#email", "demo-admin@example.org");
await page.type("#password", "demo-password-123");
await Promise.all([page.waitForNavigation(), page.click("button[type=submit]")]);

// On a phone, Settings is a list of sections, each with a way back.
await page.setViewport({ width: 390, height: 844 });
await page.goto(BASE + "/settings");
const sections = await page.$$eval("main .list-card a", (as) => as.filter((a) => a.offsetParent).map((a) => a.getAttribute("href")));
if (sections.length !== 5) fail(`expected 5 sections, saw ${sections}`);
for (const s of sections) {
  await page.goto(BASE + s);
  if (!page.url().endsWith(s)) fail(`${s} did not open`);
  if (await page.evaluate(() => document.documentElement.scrollWidth > innerWidth)) fail(`${s} is wider than the phone`);
}
await page.goto(BASE + "/settings/event-defaults");
const minutes = await page.$eval("#defaultTurnaroundMinutes", (i) => i.value);
await page.$eval("#defaultTurnaroundMinutes", (i) => { i.value = "75"; });
await page.$$eval("button", (bs) => bs.find((b) => b.textContent.trim() === "Save changes")?.click());
await wait(2000); await page.reload();
if (await page.$eval("#defaultTurnaroundMinutes", (i) => i.value) !== "75") fail("turnaround not saved");
await page.setViewport({ width: 1366, height: 900 });

await page.goto(BASE + "/settings");
const oldName = await page.$eval("#appName", (i) => i.value);
await page.$eval("#appName", (i) => { i.value = ""; });
await page.type("#appName", "Kit Check");
await (await page.$("#logo")).uploadFile(png);
await page.$$eval("button", (bs) => bs.find((b) => b.textContent.trim() === "Save changes")?.click());
await wait(2500);
console.log("save:", await status());
await page.reload();
const side = await page.$eval("header", (a) => ({ text: a.textContent, logo: !!a.querySelector("img[src^='data:image/png']") }));
if (!side.text.includes("Kit Check")) fail("app name not shown in the top bar");
if (!side.logo) fail("logo not shown in the top bar");
await page.screenshot({ path: `${out}/settings-branding.png` });
// Restore.
await page.$eval("#appName", (i) => { i.value = ""; });
await page.type("#appName", oldName);
await page.click("input[name=removeLogo]");
await page.$$eval("button", (bs) => bs.find((b) => b.textContent.trim() === "Save changes")?.click());
await wait(2500);
await page.reload();
if (await page.$("header img")) fail("logo not removed");
await page.goto(BASE + "/settings/event-defaults");
if (await page.$eval("#defaultTurnaroundMinutes", (i) => i.value) !== "75") fail("saving Organisation changed the turnaround");
await page.$eval("#defaultTurnaroundMinutes", (i, v) => { i.value = v; }, minutes);
await page.$$eval("button", (bs) => bs.find((b) => b.textContent.trim() === "Save changes")?.click());
await wait(2000);

for (const g of ["volunteer", "event-manager", "admin"]) {
  await page.goto(`${BASE}/help?guide=${g}`);
  const h = await page.$$eval("main h3", (hs) => hs.length);
  console.log(`help ${g}: ${h} sections`);
  if (h < 3) fail(`guide ${g} looks empty`);
}
await page.screenshot({ path: `${out}/help-admin.png`, fullPage: true });
console.log("console errors:", errors.length ? errors : "none");
if (errors.length) process.exitCode = 1;
await browser.close();
