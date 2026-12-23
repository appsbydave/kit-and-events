import puppeteer from "puppeteer-core";
// Limiting a role to one site, and saved settings staying as saved. Needs a running app freshly seeded with demo data.
// Usage: BASE_URL=http://localhost:3000 CHROME_PATH=/usr/bin/google-chrome node tests/e2e/site-limits.mjs
const BASE = process.env.BASE_URL ?? "http://localhost:3000";
const browser = await puppeteer.launch({ executablePath: process.env.CHROME_PATH ?? "/usr/bin/google-chrome", args: ["--no-sandbox"], headless: true });
const errors = [];
const check = (ok, what) => { console.log(ok ? "ok  " : "FAIL", what); if (!ok) process.exitCode = 1; };
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const login = async (who) => {
  const page = await (await browser.createBrowserContext()).newPage();
  page.on("pageerror", (e) => errors.push(String(e)));
  await page.goto(BASE + "/login");
  await page.type("#email", `demo-${who}@example.org`); await page.type("#password", "demo-password-123");
  await Promise.all([page.waitForNavigation(), page.click("button[type=submit]")]);
  return page;
};
const open = (page, url) => page.goto(url.startsWith("http") ? url : BASE + url, { waitUntil: "networkidle0" });
const press = async (page, label) => {
  for (const b of await page.$$("button")) if ((await b.evaluate((x) => x.textContent.trim())) === label) { await b.click(); await wait(2000); return; }
  throw new Error(`No button "${label}"`);
};
const link = (page, text) => page.$$eval("main a", (as, t) => as.find((a) => a.textContent.includes(t))?.href, text);
const status = async (page) => (await page.$$eval("[role=status]", (els) => els.map((e) => e.textContent.trim()).filter(Boolean))).join(" ");
const chosen = (page, sel) => page.$eval(sel, (s) => s.selectedOptions[0].textContent);
const choose = (page, sel, text) => page.$eval(sel, (s, t) => { s.value = [...s.options].find((o) => o.textContent === t).value; s.dispatchEvent(new Event("change", { bubbles: true })); }, text);
const ticks = (page) => page.$$eval("button[aria-pressed]", (b) => b.length);

const admin = await login("admin");
const volunteer = await login("volunteer");
await open(volunteer, "/events");
const event = (await link(volunteer, "Youth Weekend")).split("?")[0] + "?tab=pick";
await open(volunteer, event);
check((await ticks(volunteer)) > 0, "a volunteer for all sites can tick");

await open(admin, "/settings/people");
const person = await link(admin, "Demo Volunteer");
await open(admin, person);
await choose(admin, "select[name=site_0]", "Only Livingston");
await press(admin, "Save");
check((await status(admin)).includes("Saved"), "site limit saved");
check((await chosen(admin, "select[name=site_0]")) === "Only Livingston", "the site still shows after saving");
await press(admin, "Save");
await open(admin, person);
check((await chosen(admin, "select[name=site_0]")) === "Only Livingston", "saving twice doesn't undo it");

// The volunteer's page was open before the limit, so this is a direct request to the server.
await volunteer.click("button[aria-pressed=false]");
await wait(2000);
check(/only covers your own site/.test(await status(volunteer)), "the server refuses a tick at another site");
await open(volunteer, event);
check((await ticks(volunteer)) === 0, "and the ticks are no longer offered");

// A refused form keeps what was filled in.
await open(admin, person);
await choose(admin, "select[name=role_0]", "Choose a role…");
await admin.$eval("#displayName", (i) => { i.value = "Renamed"; });
await press(admin, "Save");
check((await status(admin)).includes("✕"), "having no role is refused");
check((await admin.$eval("#displayName", (i) => i.value)) === "Renamed", "a refused form keeps what was typed");

await open(admin, person);
await choose(admin, "select[name=site_0]", "All sites");
await press(admin, "Save");

const boxes = "main fieldset label input";
await open(admin, "/kits/built-in");
const n = await admin.$$eval("main fieldset label", (ls) => ls.findIndex((l) => !l.textContent.includes("Everything here") && !l.querySelector("input").checked));
const ticked = () => admin.$$eval(boxes, (xs, i) => xs[i].checked, n);
await admin.$$eval(boxes, (xs, i) => xs[i].click(), n);
await press(admin, "Save built-in kit");
check(await ticked(), "a built-in tick stays ticked after saving");
await open(admin, "/kits/built-in");
check(await ticked(), "and after reloading");

console.log("errors:", errors);
if (errors.length) process.exitCode = 1;
await browser.close();
