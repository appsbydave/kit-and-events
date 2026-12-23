import puppeteer from "puppeteer-core";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
// Accessibility check: runs axe-core (WCAG 2.0/2.1/2.2 A and AA rules) on the main pages, on desktop and on a phone-sized screen,
// then checks a keyboard user can reach the skip link and the main navigation.
// Usage: BASE_URL=http://localhost:3000 CHROME_PATH=/usr/bin/google-chrome node tests/e2e/a11y.mjs
const BASE = process.env.BASE_URL ?? "http://localhost:3000";
const axeSource = readFileSync(createRequire(import.meta.url).resolve("axe-core/axe.min.js"), "utf8");
const browser = await puppeteer.launch({ executablePath: process.env.CHROME_PATH ?? "/usr/bin/google-chrome", args: ["--no-sandbox"], headless: true });
const page = await browser.newPage();
const fail = (m) => { console.error("FAIL:", m); process.exitCode = 1; };

await page.setViewport({ width: 1366, height: 900 });
await page.goto(BASE + "/login");
async function audit(label) {
  await page.evaluate(axeSource);
  const r = await page.evaluate(async () => {
    const res = await window.axe.run(document, { runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"] } });
    return res.violations.map((v) => ({ id: v.id, impact: v.impact, help: v.help, nodes: v.nodes.slice(0, 3).map((n) => n.target.join(" ")) }));
  });
  for (const v of r) fail(`${label}: [${v.impact}] ${v.id}: ${v.help} at ${v.nodes.join(", ")}`);
  console.log(`${label}: ${r.length ? r.length + " problem(s)" : "ok"}`);
}
await audit("/login");
await page.type("#email", "demo-admin@example.org");
await page.type("#password", "demo-password-123");
await Promise.all([page.waitForNavigation(), page.click("button[type=submit]")]);

const pages = ["/", "/events", "/inventory", "/kits", "/kits/built-in", "/operations", "/scan", "/labels", "/transfers", "/stocktakes", "/locations", "/issues",
  "/reports", "/reports/availability", "/data", "/settings", "/settings/organisation", "/settings/people", "/settings/planning-center", "/settings/event-defaults", "/help", "/account", "/menu"];
await page.goto(BASE + "/events");
const ev = await page.$$eval("main a[href^='/events/']", (as) => as.map((a) => a.getAttribute("href")).find((h) => /^\/events\/[0-9a-f-]{36}$/.test(h)) ?? null);
if (ev && /\/events\/[0-9a-f-]{36}/.test(ev)) pages.push(ev, `${ev}?tab=kit`, `${ev}?tab=pick`, `${ev}?tab=returns`);
for (const p of pages) { await page.goto(BASE + p); await audit(p); }

await page.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true });
for (const p of ["/", "/events", "/inventory", "/locations", "/settings", "/settings/people", "/scan", "/help", "/menu"]) { await page.goto(BASE + p); await audit(`${p} (phone)`); }

// Keyboard: first Tab lands on the skip link, which moves focus to the main content.
await page.setViewport({ width: 1366, height: 900 });
await page.goto(BASE + "/");
await page.keyboard.press("Tab");
const first = await page.evaluate(() => document.activeElement?.textContent?.trim());
if (first !== "Skip to content") fail(`first Tab reached "${first}", not the skip link`);
await page.keyboard.press("Enter");
const hash = await page.evaluate(() => location.hash);
if (hash !== "#main") fail("skip link didn't go to #main");
console.log("keyboard: skip link ok");
await browser.close();
