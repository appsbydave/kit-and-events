import puppeteer from "puppeteer-core";
import jsQR from "jsqr";
import { mkdirSync } from "node:fs";
// Prints labels to a stand-in P15 (a fake navigator.bluetooth that speaks the printer's protocol), then
// reads the QR code back out of the bytes it was sent. Uses the demo data.
// Usage: BASE_URL=http://localhost:3000 CHROME_PATH=/usr/bin/google-chrome node tests/e2e/label-printer.mjs
const BASE = process.env.BASE_URL ?? "http://localhost:3000";
const out = process.env.SHOTS_DIR ?? "test-results/screens";
mkdirSync(out, { recursive: true });
const browser = await puppeteer.launch({ executablePath: process.env.CHROME_PATH ?? "/usr/bin/google-chrome", args: ["--no-sandbox"], headless: true });
const page = await browser.newPage();
const errors = [];
page.on("pageerror", (e) => errors.push(String(e)));
page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
const fail = (m) => { console.error("FAIL:", m); process.exitCode = 1; };
await page.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true });

await page.evaluateOnNewDocument(() => {
  const fake = (window.__p15 = { jobs: [], chooser: 0, paperOutAt: -1, drop: null });
  const char = (onStart) => Object.assign(new EventTarget(), {
    async startNotifications() { onStart?.(); }, async stopNotifications() {},
    say(...b) { this.value = new DataView(Uint8Array.from(b).buffer); this.dispatchEvent(new Event("characteristicvaluechanged")); },
  });
  const make = () => {
    const rx = char(), cx = char(() => setTimeout(() => cx.say(1, 4), 10));
    let buf = [];
    const tx = Object.assign(char(), { async writeValueWithoutResponse(b) {
      buf.push(...new Uint8Array(b));
      setTimeout(() => cx.say(1, 1), 1);
      const n = buf.length;
      if (buf[n - 4] === 0x10 && buf[n - 3] === 0xff && buf[n - 2] === 0xf1 && buf[n - 1] === 0x45) {
        const job = buf; buf = [];
        setTimeout(() => {
          if (fake.jobs.length === fake.paperOutAt) { fake.paperOutAt = -1; return rx.say(0xff, 1); }
          fake.jobs.push(job); rx.say(0x4f, 0x4b);
        }, 20);
      }
    } });
    return { "0000ff01": rx, "0000ff02": tx, "0000ff03": cx };
  };
  const device = Object.assign(new EventTarget(), { id: "x", name: "P15_1234_BLE" });
  let chars;
  device.gatt = {
    async connect() { chars = make(); return device.gatt; },
    disconnect() { device.dispatchEvent(new Event("gattserverdisconnected")); },
    async getPrimaryService() { return { getCharacteristic: async (u) => chars[u.slice(0, 8)] }; },
  };
  fake.drop = () => device.gatt.disconnect();
  Object.defineProperty(navigator, "bluetooth", { configurable: true, value: { async requestDevice() {
    if (!navigator.userActivation.isActive) throw new DOMException("needs a tap", "SecurityError");
    fake.chooser++; return device;
  } } });
});

/** Turn the bytes sent for one label back into an upright picture, and read its QR code. */
function read(job) {
  const at = job.findIndex((b, i) => b === 0x1d && job[i + 1] === 0x76 && job[i + 2] === 0x30);
  const w = (job[at + 4] + job[at + 5] * 256) * 8, h = job[at + 6] + job[at + 7] * 256;
  const black = (x, y) => (job[at + 8 + y * (w / 8) + (x >> 3)] >> (7 - (x % 8))) & 1;
  const px = new Uint8ClampedArray(w * h * 4).fill(255);
  for (let y = 0; y < w; y++) for (let x = 0; x < h; x++) if (black(w - 1 - y, x)) px.fill(0, (y * h + x) * 4, (y * h + x) * 4 + 3);
  return { w, h, url: jsQR(px, h, w)?.data ?? null };
}
const jobs = () => page.evaluate(() => window.__p15.jobs);
const button = (text) => page.waitForSelector(`main ::-p-xpath(//button[contains(., "${text}")])`);
const says = (text, timeout = 30000) => page.waitForFunction((t) => [...document.querySelectorAll("main [role=status]")].some((e) => e.textContent.includes(t)), { timeout }, text).catch(() => fail(`never said "${text}"`));

await page.goto(BASE + "/login");
await page.type("#email", "demo-volunteer@example.org");
await page.type("#password", "demo-password-123");
await Promise.all([page.waitForNavigation(), page.click("button[type=submit]")]);

// One tap on an item.
await page.goto(BASE + "/inventory");
const item = await page.$$eval('main a[href^="/inventory/"]', (as) => as.map((a) => a.getAttribute("href")).find((h) => /[0-9a-f-]{36}$/.test(h)));
await page.goto(BASE + item);
await (await button("Print label")).click();
await says("Printed");
await page.screenshot({ path: `${out}/label-printed.png` });
await (await page.$("main canvas")).screenshot({ path: `${out}/label.png` });
const one = read((await jobs())[0]);
console.log("item label:", one);
if (one.w !== 96 || one.h !== 320) fail("label is not 12 × 40 mm");
if (!/^HTTPS?:\/\/[A-Z0-9.:]+\/S\/\d+$/.test(one.url ?? "")) fail("QR code can't be read back, or isn't the short link");

// The link opens the item, including after signing in.
await page.goto(one.url);
if (!page.url().endsWith(item)) fail(`label opened ${page.url()}, not ${item}`);
const visitor = await (await browser.createBrowserContext()).newPage();
await visitor.goto(one.url);
if (!visitor.url().includes("/login")) fail("label opened without signing in");
await visitor.close();

// Printer went to sleep: the next print reconnects without asking which printer again.
await (await button("Print label")).click(); await says("Printed");
await page.evaluate(() => window.__p15.drop());
await (await button("Print label")).click(); await says("Printed");
await page.waitForFunction(() => window.__p15.jobs.length === 2, { timeout: 15000 }).catch(() => fail("didn't reprint after the printer slept"));
if ((await page.evaluate(() => window.__p15.chooser)) !== 1) fail("asked for the printer more than once");

// A batch that runs out of labels carries on where it stopped.
await page.goto(BASE + "/labels");
const siteId = await page.$$eval("#under option", (os) => os[1].value);
await page.goto(`${BASE}/labels?kind=equipment&under=${siteId}`);
const total = await page.$$eval(".label svg", (s) => s.length);
if (total < 2) fail("no equipment labels listed");
await page.evaluate(() => { window.__p15.paperOutAt = 1; });
await (await button("on the label printer")).click();
await says("out of labels");
await page.screenshot({ path: `${out}/labels-out-of-paper.png` });
if ((await jobs()).length !== 1) fail("wrong count after running out");
await (await button(`Print the other ${total - 1}`)).click();
await says(`Printed ${total} labels`, 90000);
const urls = (await jobs()).map((j) => read(j).url);
console.log(`batch: ${urls.length} of ${total}, ${new Set(urls).size} different`);
if (urls.length !== total || new Set(urls).size !== total || urls.includes(null)) fail("batch labels missing, repeated or unreadable");

// A browser without Bluetooth says so.
await page.evaluate(() => Object.defineProperty(navigator, "bluetooth", { configurable: true, value: undefined }));
await (await button("on the label printer")).click();
await says("Use Chrome");

console.log("console errors:", errors.length ? errors : "none");
if (errors.length) process.exitCode = 1;
await browser.close();
