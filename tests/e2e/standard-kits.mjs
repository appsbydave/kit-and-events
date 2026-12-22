import puppeteer from "puppeteer-core";
import { mkdirSync } from "node:fs";
// Built-in kit and one-tap standard kits, against a running app seeded with demo data (reseed before each run).
// Usage: BASE_URL=http://localhost:3000 CHROME_PATH=/usr/bin/google-chrome node tests/e2e/standard-kits.mjs
const BASE = process.env.BASE_URL ?? "http://localhost:3000";
const out = process.env.SHOTS_DIR ?? "test-results/screens";
mkdirSync(out, { recursive: true });
const browser = await puppeteer.launch({ executablePath: process.env.CHROME_PATH ?? "/usr/bin/google-chrome", args: ["--no-sandbox"], headless: true });
const page = await browser.newPage();
await page.setViewport({ width: 390, height: 844 });
const errors = [];
page.on("pageerror", (e) => errors.push(String(e)));
page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
const shot = (n) => page.screenshot({ path: `${out}/${n}.png`, fullPage: true });
const fail = (m) => { console.error("FAIL:", m); process.exitCode = 1; };
const text = () => page.$eval("main", (m) => m.innerText);
const click = async (label) => {
  for (const b of await page.$$("main button")) if ((await b.evaluate((x) => x.textContent.trim())) === label) { await b.click(); return; }
  throw new Error("No button " + label);
};
const waitText = (t) => page.waitForFunction((x) => document.querySelector("main").innerText.includes(x), { timeout: 10000 }, t);

await page.goto(BASE + "/login");
await page.type("#email", "demo-admin@example.org");
await page.type("#password", "demo-password-123");
await Promise.all([page.waitForNavigation(), page.click("button[type=submit]")]);

// 1. Mark the first item at the first venue as built in.
await page.goto(BASE + "/kits/built-in");
const venue = await page.$eval('nav[aria-label="Venues"] a[aria-current]', (a) => ({ name: a.textContent, id: new URL(a.href).searchParams.get("site") }));
const item = await page.$eval("main fieldset label:last-of-type", (l) => { l.querySelector("input").click(); return l.querySelector("span").textContent; });
await click("Save built-in kit"); await waitText("built in here");
await page.reload();
if (!(await page.$$eval("main fieldset input:checked", (x) => x.length))) fail("tick not kept after reload");
await shot("built-in-kit");

// 2. Make Small PA a standard kit used at that venue.
await page.goto(BASE + "/kits");
const kit = await page.$$eval('main a[href^="/kits/"]', (as) => as.find((a) => a.textContent.includes("Small PA")).getAttribute("href"));
await page.goto(BASE + kit);
await page.click('input[name="isStandard"]'); await page.select("#venueSiteId", venue.id); await page.select("#sourceSiteId", venue.id);
await click("Save details"); await waitText("Saved");

// 3. New event with no venue: one tap adds the kit, sets the venue and brings in the built-in kit.
await page.goto(BASE + "/events/new");
await page.type("#name", "One-tap service");
await page.evaluate(() => { for (const [id, v] of [["prepStart", "2029-02-04T08:00"], ["startAt", "2029-02-04T10:00"], ["endAt", "2029-02-04T12:00"], ["returnDue", "2029-02-04T13:00"]]) document.getElementById(id).value = v; });
await Promise.all([page.waitForNavigation(), click("Create event and build kit list")]);
await waitText("Where is it?"); await shot("standard-kit-before");
await click("Add to this event"); await waitText("On this list");
let t = await text();
if (!t.includes(`Already at ${venue.name}`)) fail("built-in kit not included");
if (t.includes("Where is it?")) fail("still asking for the venue");
await page.click("main details summary"); await shot("standard-kit-added");
if (!(await text()).includes(item)) fail("built-in item not listed: " + item);
await click("Confirm and reserve"); await waitText("Confirmed & reserved").catch(() => {}); await shot("standard-kit-reserved");
const url = page.url().split("?")[0];
// Fewer of one line, without removing it: tap fast, then type.
const count = (label) => page.$eval(`input[aria-label="Quantity of ${label}"]`, (i) => i.value);
const stand = "Microphone stand (boom)";
await page.click(`button[aria-label="One more ${stand}"]`); await page.click(`button[aria-label="One more ${stand}"]`); await page.click(`button[aria-label="One fewer ${stand}"]`);
const settled = () => page.waitForFunction(() => !document.querySelector('main [aria-busy="true"]'), { timeout: 10000 });
await settled(); await page.reload();
if ((await count(stand)) !== "3") fail("stepper did not keep 3: " + (await count(stand)));
await page.click(`input[aria-label="Quantity of ${stand}"]`, { count: 3 }); await page.keyboard.type("1"); await page.keyboard.press("Enter");
await new Promise((r) => setTimeout(r, 300)); await settled(); await shot("quantity-changed"); await page.reload();
if ((await count(stand)) !== "1") fail("typed quantity not kept");
await page.goto(url + "/print/kit-list");
if (!(await page.$eval("body", (b) => b.innerText.includes("Already at the venue")))) fail("built-in kit missing from the printed list");
await page.goto(url + "?tab=pick"); await shot("standard-kit-pick");
await page.goto(url + "?tab=kit");
await click("Take it off"); await waitText("Add to this event"); await waitText("Nothing reserved yet");
await shot("standard-kit-removed");

console.log("console errors:", errors);
if (errors.length) fail("console errors");
await browser.close();
