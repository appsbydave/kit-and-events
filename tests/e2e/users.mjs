import puppeteer from "puppeteer-core";
// Users & temporary passwords, against a running app seeded with demo data.
// Usage: BASE_URL=http://localhost:3000 CHROME_PATH=/usr/bin/google-chrome node tests/e2e/users.mjs
const BASE = process.env.BASE_URL ?? "http://localhost:3000";
const browser = await puppeteer.launch({ executablePath: process.env.CHROME_PATH ?? "/usr/bin/google-chrome", args: ["--no-sandbox"], headless: true });
const page = await browser.newPage();
const errors = [];
page.on("pageerror", (e) => errors.push(String(e)));
const fail = (m) => { console.error("FAIL:", m); process.exitCode = 1; };
const status = async () => (await page.$$eval("[role=status]", (els) => els.map((e) => e.textContent.trim()).filter(Boolean))).join(" ");
const login = async (email, pw) => {
  await page.deleteCookie(...(await page.cookies()));
  await page.goto(BASE + "/login");
  await page.type("#email", email); await page.type("#password", pw);
  await Promise.all([page.waitForNavigation(), page.click("button[type=submit]")]);
};
const email = `e2e-${Date.now()}@example.org`;
await login("demo-admin@example.org", "demo-password-123");
await page.goto(BASE + "/settings/people");
await page.type("#displayName", "E2E Admin"); await page.type("#email", email);
await page.select('select[name="role_0"]', "admin");
for (const b of await page.$$("button")) if ((await b.evaluate((x) => x.textContent)) === "Add person") { await b.click(); break; }
await new Promise((r) => setTimeout(r, 2500));
const msg = await status(); console.log("add:", msg);
const temp = /Temporary password: (\S+)/.exec(msg)?.[1];
if (!temp) fail("no temp password");
await login(email, temp);
console.log("after temp login:", page.url());
if (!page.url().endsWith("/account")) fail("not sent to /account");
await page.goto(BASE + "/inventory");
if (!page.url().endsWith("/account")) fail("could browse with temporary password");
await page.type("#current", temp); await page.type("#next", "a-much-better-pass"); await page.type("#confirm", "a-much-better-pass");
for (const b of await page.$$("button")) if ((await b.evaluate((x) => x.textContent)) === "Change password") { await b.click(); break; }
await new Promise((r) => setTimeout(r, 2500));
console.log("change:", await status());
await page.goto(BASE + "/settings");
console.log("settings reachable:", page.url().endsWith("/settings"));
if (!page.url().endsWith("/settings")) fail("still blocked after change");
console.log("errors:", errors); if (errors.length) fail("page errors");
await browser.close();
