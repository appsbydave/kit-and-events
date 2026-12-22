import jsQR from "jsqr";
import QRCode from "qrcode";
import { beforeAll, describe, expect, it } from "vitest";
import { LABEL_H, LABEL_W, layoutLabel } from "@/lib/label-layout";
import { sql } from "@/server/db";
import { intakeAsset } from "@/server/services/inventory";
import { prepareLabels, shortLabelUrl, splitName } from "@/server/services/labels";
import { extractCode, resolveCode } from "@/server/services/scan";
import { makeLocation, makeOrg, makeProduct } from "./helpers";

const ORIGIN = "https://kitlist.appsbydave.com";
let org: Awaited<ReturnType<typeof makeOrg>>;
let other: Awaited<ReturnType<typeof makeOrg>>;
let site: string, shelf: string, cable: string, speaker: string, asset: string;

beforeAll(async () => {
  org = await makeOrg();
  other = await makeOrg();
  site = await makeLocation(org.orgId, "Ladycroft", "site");
  shelf = await makeLocation(org.orgId, "Loft", "cupboard", site);
  cable = await makeProduct(org.orgId, "XLR cable (Van Damme 5 m)", "bulk");
  speaker = await makeProduct(org.orgId, "Speaker (RCF ART 310)", "serialised");
  asset = await intakeAsset(org.admin, { productId: speaker, assetCode: "SPK-1", homeLocationId: shelf });
});

describe("Label contents", () => {
  it("splits make and model off the name", () => {
    expect(splitName("Projector 3 (stage right) (Panasonic EX-500)")).toEqual({ title: "Projector 3 (stage right)", sub: "Panasonic EX-500" });
    expect(splitName("Gaffer tape", "GAFF")).toEqual({ title: "Gaffer tape", sub: "GAFF" });
  });

  it("gives each thing a short link that keeps its number when reprinted and scans back to it", async () => {
    const targets = [{ kind: "location", id: shelf }, { kind: "product", id: cable }, { kind: "asset", id: asset }] as const;
    const first = await prepareLabels(org.admin, [...targets], ORIGIN);
    expect(first.map((l) => [l.title, l.sub])).toEqual([["Loft", "Ladycroft"], ["XLR cable", "Van Damme 5 m"], ["SPK-1", "Speaker"]]);
    expect(new Set(first.map((l) => l.url)).size).toBe(3);
    const before = await sql`SELECT last_value FROM label_links_n_seq`;
    expect(await prepareLabels(org.admin, [...targets], ORIGIN)).toEqual(first);
    expect(await sql`SELECT last_value FROM label_links_n_seq`).toEqual(before);

    expect(await resolveCode(org.admin, first[0].url)).toMatchObject({ type: "location", locationId: shelf });
    expect(await resolveCode(org.admin, first[1].url)).toMatchObject({ type: "product", productId: cable });
    expect(await resolveCode(org.admin, first[2].url.toLowerCase())).toMatchObject({ type: "asset", assetId: asset });
    expect(await resolveCode(org.admin, extractCode(first[2].url))).toMatchObject({ type: "asset", assetId: asset });
    expect(await resolveCode(org.admin, `${ORIGIN}/S/99999999`)).toMatchObject({ type: "unknown" });
  });

  it("keeps organisations apart", async () => {
    const [l] = await prepareLabels(org.admin, [{ kind: "product", id: cable }], ORIGIN);
    expect(await resolveCode(other.admin, l.url)).toMatchObject({ type: "unknown" });
    await expect(prepareLabels(other.admin, [{ kind: "product", id: cable }], ORIGIN)).rejects.toThrow(/no longer exists/);
  });

  it("copes with two people printing the same new label at once", async () => {
    const p = await makeProduct(org.orgId, "Stand", "bulk");
    const all = await Promise.all([1, 2, 3, 4].map(() => prepareLabels(org.admin, [{ kind: "product", id: p }], ORIGIN)));
    expect(new Set(all.map((x) => x[0].url)).size).toBe(1);
  });
});

describe("Label layout", () => {
  const measure = (t: string, px: number, bold: boolean) => t.length * px * (bold ? 0.62 : 0.57); // about Lexend's width
  const size = (url: string) => QRCode.create(url, { errorCorrectionLevel: "M" }).modules.size;

  it("keeps the code to 25 squares at 3 dots each, about 9 mm, up to label 99999", () => {
    const s = size(shortLabelUrl(ORIGIN, 99999));
    expect(s).toBe(25);
    expect(layoutLabel("X", "", s, measure).qr.scale).toBe(3);
  });

  it.each([
    ["Video distribution amp", "Extron DA RGB/YUV series"], ["Mac mini with Apple M1 Chip", "Apple MGNR3B/A"],
    ["Video switcher", "Blackmagic Design ATEM Mini Extreme"], ["Loft", ""], ["Supercalifragilisticexpialidocious", "x"],
    ["A very long name that nobody should really use but somebody certainly will one day", "And a make and model that also goes on for far too long to fit"],
  ])("fits %s on the label", (title, sub) => {
    const { lines, qr } = layoutLabel(title, sub, 25, measure);
    for (const l of lines) {
      expect(l.x).toBeGreaterThanOrEqual(qr.x + 25 * qr.scale + 4 * qr.scale);
      expect(l.x + measure(l.text, l.px, l.bold)).toBeLessThanOrEqual(LABEL_W);
      expect(l.y).toBeGreaterThanOrEqual(0);
      expect(l.y + l.px).toBeLessThanOrEqual(LABEL_H);
    }
  });

  it("draws a code a scanner can read", () => {
    const url = shortLabelUrl(ORIGIN, 1234);
    const { modules } = QRCode.create(url, { errorCorrectionLevel: "M" });
    const { qr } = layoutLabel("XLR", "", modules.size, measure);
    const px = new Uint8ClampedArray(LABEL_W * LABEL_H * 4).fill(255);
    for (let y = 0; y < modules.size * qr.scale; y++) for (let x = 0; x < modules.size * qr.scale; x++)
      if (modules.get(Math.floor(y / qr.scale), Math.floor(x / qr.scale))) px.fill(0, ((y + qr.y) * LABEL_W + x + qr.x) * 4, ((y + qr.y) * LABEL_W + x + qr.x) * 4 + 3);
    expect(jsQR(px, LABEL_W, LABEL_H)?.data).toBe(url);
  });
});
