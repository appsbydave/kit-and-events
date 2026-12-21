import puppeteer from "puppeteer-core";
import { mkdirSync } from "node:fs";
// Kits & Templates browser check against a running app seeded with demo data.
// Usage: BASE_URL=http://localhost:3000 CHROME_PATH=/usr/bin/google-chrome node tests/e2e/kits.mjs
const BASE = process.env.BASE_URL ?? "http://localhost:3000";
const out = process.env.SHOTS_DIR ?? "test-results/screens";
mkdirSync(out, { recursive: true });
const browser = await puppeteer.launch({ executablePath: process.env.CHROME_PATH ?? "/usr/bin/google-chrome", args: ["--no-sandbox"], headless: true });
const page = await browser.newPage();
const errors = [];
page.on("pageerror", (e) => errors.push(String(e)));
page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
const shot = async (n, w = 1366) => { await page.setViewport({ width: w, height: 900 }); await page.screenshot({ path: `${out}/${n}.png`, fullPage: true }); };
const statusText = async () => page.$$eval("[role=status]", (els) => els.map((e) => e.textContent.trim()).filter(Boolean));
const fail = (m) => { console.error("FAIL:", m); process.exitCode = 1; };
const clickButton = async (label, scope = page) => {
  for (const b of await scope.$$("button")) if ((await b.evaluate((x) => x.textContent.trim())) === label) { await b.click(); return; }
  throw new Error("No button " + label);
};
const settle = () => new Promise((r) => setTimeout(r, 1500));

await page.goto(BASE + "/login");
await page.type("#email", "demo-admin@example.org");
await page.type("#password", "demo-password-123");
await Promise.all([page.waitForNavigation(), page.click("button[type=submit]")]);

await page.goto(BASE + "/kits"); await shot("kits-list");
const kitHref = await page.$$eval('main a[href^="/kits/"]', (as) => as.find((a) => a.textContent.includes("Small PA"))?.getAttribute("href"));
if (!kitHref) fail("Small PA kit not listed");
await page.goto(BASE + kitHref); await shot("kit-detail");
const made = await page.$eval("main", (m) => /(\d+)\s+complete kits?/.exec(m.textContent)?.[1]);
console.log("Small PA kits free today:", made);
if (made === undefined) fail("buildability not shown");

// Add a nested kit (Projection kit) as an optional line, then check it appears.
const projValue = await page.$$eval("#ref option", (os) => os.find((o) => o.textContent.includes("Projection kit"))?.value);
await page.select("#ref", projValue);
await page.click("#addOptional");
await clickButton("Add to kit"); await settle();
console.log("add status:", await statusText());
await page.reload();
if (!(await page.$eval("main", (m) => m.textContent.includes("Full list (nested kits expanded)")))) fail("nested kit not shown");
await shot("kit-detail-nested");

// Loop guard: open Projection kit and try to add Small PA inside it.
const projHref = await page.$$eval('main a[href^="/kits/"]', (as) => as.find((a) => a.textContent.includes("Projection kit"))?.getAttribute("href"));
await page.goto(BASE + projHref);
const paValue = await page.$$eval("#ref option", (os) => os.find((o) => o.textContent.includes("Small PA"))?.value);
await page.select("#ref", paValue);
await clickButton("Add to kit"); await settle();
const loop = (await statusText()).join(" ");
console.log("loop status:", loop);
if (!/loop/.test(loop)) fail("loop not refused");

// Template → create event from template
await page.goto(BASE + "/kits");
const tHref = await page.$$eval('main a[href^="/kits/templates/"]', (as) => as[0]?.getAttribute("href"));
await page.goto(BASE + tHref); await shot("template-detail");
await Promise.all([page.waitForNavigation(), page.click('a[href^="/events/new?template="]')]);
await shot("event-new-from-template");
await page.type("#name", "Youth night (browser test)");
const submit = await page.$$eval("button[type=submit]", (bs) => bs.map((b) => b.textContent));
console.log("submit buttons:", submit);
await Promise.all([page.waitForNavigation(), clickButton(submit.find((s) => s.startsWith("Create event with")))]);
const lines = await page.$eval("main", (m) => m.textContent.includes("Projection kit") && m.textContent.includes("Youth Group"));
console.log("event created at", page.url(), "template lines present:", lines);
if (!lines) fail("template lines not on new event");
await shot("event-from-template");

// Mobile layout
await page.goto(BASE + kitHref); await shot("kit-detail-mobile", 390);

// Volunteer: can view kits but not change them.
await page.goto(BASE + "/login");
const cookies = await page.cookies(); await page.deleteCookie(...cookies);
await page.goto(BASE + "/login");
await page.type("#email", "demo-volunteer@example.org");
await page.type("#password", "demo-password-123");
await Promise.all([page.waitForNavigation(), page.click("button[type=submit]")]);
await page.goto(BASE + kitHref);
const volForms = await page.$$eval("button", (bs) => bs.map((b) => b.textContent.trim()).filter((t) => /Add to kit|Save|Archive|copy/i.test(t)));
console.log("volunteer edit buttons:", volForms);
if (volForms.length) fail("volunteer sees edit controls");

console.log("console errors:", errors);
if (errors.length) fail("console errors");
await browser.close();
