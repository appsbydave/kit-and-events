import puppeteer from "puppeteer-core";
import { mkdirSync } from "node:fs";
// One-off items on an event: add, change, pick, send out, bring back, and the printed lists.
// Uses the demo "Youth Weekend Away" event and leaves its items dealt with, so it can be run again.
// Usage: BASE_URL=http://localhost:3000 CHROME_PATH=/usr/bin/google-chrome node tests/e2e/extras.mjs
const BASE = process.env.BASE_URL ?? "http://localhost:3000";
const out = process.env.SHOTS_DIR ?? "test-results/screens";
mkdirSync(out, { recursive: true });
const browser = await puppeteer.launch({ executablePath: process.env.CHROME_PATH ?? "/usr/bin/google-chrome", args: ["--no-sandbox"], headless: true });
const page = await browser.newPage();
const errors = [];
page.on("pageerror", (e) => errors.push(String(e)));
page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
const fail = (m) => { console.error("FAIL:", m); process.exitCode = 1; };
const has = (text) => page.waitForFunction((t) => document.querySelector("main")?.textContent.includes(t), { timeout: 15000 }, text).catch(() => fail(`never saw "${text}"`));
const tick = async (label) => {
  const b = await page.waitForSelector(`button[aria-label="${label}"][aria-pressed=false]`, { timeout: 15000 }).catch(() => null);
  if (!b) return fail(`no tick for "${label}"`);
  await b.click();
};
const stamp = Date.now().toString().slice(-5);
const bench = `Benches ${stamp}`, flowers = `Flowers ${stamp}`;
await page.setViewport({ width: 390, height: 844, deviceScaleFactor: 2 });
await page.goto(BASE + "/login");
await page.type("#email", "demo-admin@example.org");
await page.type("#password", "demo-password-123");
await Promise.all([page.waitForNavigation(), page.click("button[type=submit]")]);
await page.goto(BASE + "/events");
const href = await page.$$eval('main a[href^="/events/"]', (as) => as.find((a) => a.textContent.includes("Youth Weekend Away"))?.getAttribute("href"));
const ev = BASE + href.split("?")[0];

await page.goto(ev + "?tab=kit");
const place = await page.$eval("#extra-places option", (o) => o.value);
const addItem = async (name, qty, where) => {
  await page.type("#name-new", name);
  await page.$eval("#qty-new", (e) => { e.value = ""; });
  await page.type("#qty-new", String(qty));
  await page.type("#place-new", where);
  await page.keyboard.press("Enter");
  await has(`${qty} × ${name}`);
  await page.waitForFunction(() => document.querySelector("#name-new").value === "", { timeout: 15000 });
};
await addItem(bench, 4, place);
await addItem(flowers, 1, "Florist on the High Street");
const panel = await page.evaluateHandle(() => document.querySelector("#name-new").closest("section"));
await (panel.asElement() ?? page).screenshot({ path: `${out}/extras-kit-list-phone.png` });
if (await page.evaluate(() => document.documentElement.scrollWidth > innerWidth)) fail("kit list scrolls sideways on a phone");

for (const kind of ["kit-list", "pick-list"]) {
  await page.goto(`${ev}/print/${kind}`);
  const text = await page.$eval("main", (m) => m.textContent);
  for (const t of [bench, flowers, "Florist on the High Street"]) if (!text.includes(t)) fail(`${kind} print is missing "${t}"`);
}

await page.goto(ev + "?tab=pick");
await page.screenshot({ path: `${out}/extras-pick-phone.png`, fullPage: true });
for (const n of [bench, flowers]) { await tick(`${n} picked`); await page.waitForSelector(`button[aria-label="${n} picked"][aria-pressed=true]`, { timeout: 15000 }).catch(() => fail(`${n} did not stay ticked`)); }
await page.$$eval("button", (bs) => bs.find((b) => b.textContent.startsWith("Send out everything picked"))?.click());
await page.waitForFunction(() => ![...document.querySelectorAll("button")].some((b) => /^Send out everything|^Sending/.test(b.textContent)), { timeout: 15000 }).catch(() => fail("send out did not finish"));

await page.goto(ev + "?tab=returns");
await page.screenshot({ path: `${out}/extras-returns-phone.png`, fullPage: true });
await tick(`${bench} back in its place`);
await page.waitForSelector(`[role=img][aria-label="${bench} dealt with"]`, { timeout: 15000 }).catch(() => fail("bench not returned"));
await page.evaluate((n) => { const li = [...document.querySelectorAll("li")].find((l) => l.textContent.includes(n)); li.querySelectorAll("details").forEach((d) => { d.open = true; }); [...li.querySelectorAll("button")].find((b) => b.textContent === "Used up or left there").click(); }, flowers);
await page.waitForSelector(`[role=img][aria-label="${flowers} dealt with"]`, { timeout: 15000 }).catch(() => fail("flowers not dealt with"));

if (errors.length) fail("console errors: " + errors.join(" | "));
console.log(process.exitCode ? "extras: FAILED" : "extras: ok");
await browser.close();
