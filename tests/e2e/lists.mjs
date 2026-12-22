import puppeteer from "puppeteer-core";
// List pages on a phone: filter chips apply at once, survive the back button, and rows open the right page. Read-only.
// Usage: BASE_URL=http://localhost:3000 CHROME_PATH=/usr/bin/google-chrome node tests/e2e/lists.mjs
const BASE = process.env.BASE_URL ?? "http://localhost:3000";
const browser = await puppeteer.launch({ executablePath: process.env.CHROME_PATH ?? "/usr/bin/google-chrome", args: ["--no-sandbox"], headless: true });
const page = await browser.newPage();
await page.setViewport({ width: 390, height: 844 });
const errors = [];
page.on("pageerror", (e) => errors.push(String(e)));
page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
const fail = (m) => { console.error("FAIL:", m); process.exitCode = 1; };
const settle = () => new Promise((r) => setTimeout(r, 1500));
const rows = () => page.$$eval(".list-card > li", (l) => l.filter((x) => x.offsetParent).map((x) => x.innerText));
const fits = async (n) => { if (await page.evaluate(() => document.documentElement.scrollWidth > innerWidth)) fail(`${n} is wider than the phone`); };
const clickIn = async (selector, label) => {
  for (const el of await page.$$(selector)) if ((await el.evaluate((x) => x.textContent)) === label) { await el.click(); return; }
  fail(`no ${label} control`);
};

await page.goto(BASE + "/login");
await page.type("#email", "demo-admin@example.org");
await page.type("#password", "demo-password-123");
await Promise.all([page.waitForNavigation(), page.click("button[type=submit]")]);

await page.goto(BASE + "/inventory"); await fits("inventory");
const all = (await rows()).length;
await page.select("select[name=tracking]", "consumable"); await settle();
const some = (await rows()).length;
if (!(some > 0 && some < all)) fail(`type chip did not filter (${all} then ${some})`);
if (!page.url().includes("tracking=consumable")) fail("filter is not in the address");
await page.goBack(); await settle();
if ((await rows()).length !== all) fail("back did not restore the list");
if ((await page.$eval("select[name=tracking]", (s) => s.value)) !== "") fail("chip still shows the old choice after going back");
await page.type("main input[name=q]", "xlr"); await page.keyboard.press("Enter"); await settle();
const xlr = await rows();
if (!xlr.length || !xlr.every((r) => /xlr/i.test(r))) fail("search did not filter");
await page.select("select[name=tracking]", "bulk"); await settle();
if (!page.url().includes("q=xlr")) fail("choosing a chip lost the search");
await clickIn("main form a", "Clear"); await settle();
if ((await rows()).length !== all || (await page.$eval("main input[name=q]", (i) => i.value))) fail("Clear did not reset everything");

await page.goto(BASE + "/events"); await fits("events");
const events = (await rows()).length;
await page.click("main form summary");
await page.$eval("#efrom", (i) => { i.value = "2090-01-01"; });
await clickIn("main form button", "Apply"); await settle();
if (!events || (await rows()).length) fail("date filter did not apply");

await page.goto(BASE + "/locations"); await fits("locations");
await page.type("main input[name=q]", "cable box"); await page.keyboard.press("Enter"); await settle();
const found = await rows();
if (!found.some((r) => /cable box/i.test(r)) || !/site/i.test(found[0] ?? "")) fail("location search should keep the places it is inside");
await page.click(".list-card > li:last-child a"); await settle();
if (!/\/locations\/[0-9a-f-]{36}/.test(page.url())) fail("a location row did not open its page");
console.log("errors:", errors.length ? errors : "none"); if (errors.length) process.exitCode = 1;
await browser.close();
