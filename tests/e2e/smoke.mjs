

import puppeteer from "puppeteer-core";
import { mkdirSync } from "node:fs";
// Smoke test against a running app seeded with demo data (npm run db:seed-demo).
// Usage: BASE_URL=http://localhost:3000 CHROME_PATH=/usr/bin/google-chrome node tests/e2e/smoke.mjs
const BASE = process.env.BASE_URL ?? "http://localhost:3000";
const out = process.env.SHOTS_DIR ?? "test-results/screens";
mkdirSync(out, { recursive: true });
const browser = await puppeteer.launch({ executablePath: process.env.CHROME_PATH ?? "/usr/bin/google-chrome", args: ["--no-sandbox"], headless: true });
const page = await browser.newPage();
const errors = [];
page.on("pageerror", (e) => errors.push(String(e)));
page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
const shot = async (n, w = 1366) => { await page.setViewport({ width: w, height: 900 }); await page.screenshot({ path: `${out}/${n}.png`, fullPage: true }); };
const statusText = async () => page.$$eval('[role=status]', (els) => els.map((e) => e.textContent.trim()).filter(Boolean));

await page.goto(BASE + "/inventory");
console.log("redirected to", page.url());
await page.type("#email", "demo-admin@example.org");
await page.type("#password", "demo-password-123");
await Promise.all([page.waitForNavigation(), page.click("button[type=submit]")]);
console.log("after login", page.url());
await shot("inventory");
await page.goto(BASE + "/"); await shot("dashboard");
await page.goto(BASE + "/locations"); await shot("locations");
await page.goto(BASE + "/events"); await shot("events");
const evLinks = await page.$$eval('main a[href^="/events/"]', (as) => as.map((a) => a.getAttribute("href")).filter((h) => !h.includes("new")));
console.log("event links", evLinks);
for (const l of evLinks) { await page.goto(BASE + l + "?tab=kit"); await shot("event-kit-" + evLinks.indexOf(l)); }
// Sunday service (draft, x2 kit from Livingston) -> try confirm, expect refusal with shortage message
await page.goto(BASE + evLinks[evLinks.length - 1] + "?tab=kit");
const btns = await page.$$("button");
for (const b of btns) { const t = await b.evaluate((x) => x.textContent); if (t.includes("Confirm and reserve")) { await b.click(); break; } }
await new Promise((r) => setTimeout(r, 2000));
console.log("confirm status:", await statusText());
await shot("event-after-confirm");
// product page
await page.goto(BASE + "/inventory");
const prod = await page.$eval('main a[href^="/inventory/"]:not([href="/inventory/new"])', (a) => a.getAttribute("href"));
await page.goto(BASE + prod); await shot("product");
// mobile
await page.goto(BASE + "/"); await shot("dashboard-mobile", 390);
await page.goto(BASE + "/search?q=xlr"); await shot("search");
// volunteer cannot reach new-equipment page
const ctx = await browser.createBrowserContext();
const v = await ctx.newPage();
await v.goto(BASE + "/login");
await v.type("#email", "demo-volunteer@example.org"); await v.type("#password", "demo-password-123");
await Promise.all([v.waitForNavigation(), v.click("button[type=submit]")]);
await v.goto(BASE + "/inventory/new");
console.log("volunteer /inventory/new ->", v.url());
await v.goto(BASE + "/events/new");
console.log("volunteer /events/new ->", v.url());
console.log("page errors:", errors);
await browser.close();
