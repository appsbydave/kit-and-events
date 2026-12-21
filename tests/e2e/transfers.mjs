import puppeteer from "puppeteer-core";
import { mkdirSync } from "node:fs";
// Transfers browser check: plan, send, receive and put away a bulk transfer on the demo data.
// Usage: BASE_URL=http://localhost:3000 CHROME_PATH=/usr/bin/google-chrome node tests/e2e/transfers.mjs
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
const click = async (label) => { await page.$$eval("button", (bs, l) => bs.find((b) => b.textContent.trim() === l)?.click(), label); await wait(2000); };
await page.setViewport({ width: 1366, height: 900 });

await page.goto(BASE + "/login");
await page.type("#email", "demo-admin@example.org");
await page.type("#password", "demo-password-123");
await Promise.all([page.waitForNavigation(), page.click("button[type=submit]")]);

await page.goto(BASE + "/transfers");
const cable = await page.$$eval("#product option", (os) => os.find((o) => /XLR cable 5/.test(o.textContent))?.value);
await page.goto(`${BASE}/transfers?product=${cable}`);
await page.type("#quantity", "1");
const dest = await page.$$eval("#toLocationId option", (os) => os.find((o) => /Livingston/.test(o.textContent) && o.value)?.value);
await page.select("#toLocationId", dest);
await click("Plan transfer");
console.log("plan:", await status());
await page.reload();
await click("Send"); await page.reload();
await click("Received"); await page.reload();
await page.screenshot({ path: `${out}/transfers-received.png`, fullPage: true });
await click("Put away"); await page.reload();
await page.screenshot({ path: `${out}/transfers-done.png`, fullPage: true });
const txt = await page.$eval("main", (m) => m.textContent);
if (!/Put away/.test(txt)) fail("transfer not completed");
console.log("console errors:", errors.length ? errors : "none");
if (errors.length) process.exitCode = 1;
await browser.close();
