import { beforeAll, describe, expect, it } from "vitest";
import { sql } from "@/server/db";
import { getOrganisation, logoToDataUrl, updateOrganisation } from "@/server/services/organisation";
import { makeOrg } from "./helpers";

let org: Awaited<ReturnType<typeof makeOrg>>;
beforeAll(async () => { org = await makeOrg(); });

const file = (bytes: number[], size?: number) => ({ type: "image/png", size: size ?? bytes.length, arrayBuffer: async () => new Uint8Array(bytes).buffer });
const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0];

describe("Organisation settings", () => {
  it("saves name, app name and default turnaround, with an audit entry", async () => {
    await updateOrganisation(org.admin, { name: "St Example", appName: "Kit List", defaultTurnaroundMinutes: "90" }, null);
    expect(await getOrganisation(org.admin)).toMatchObject({ name: "St Example", app_name: "Kit List", default_turnaround_minutes: 90, logo_url: null });
    const [a] = await sql`SELECT summary FROM audit_log WHERE entity_type = 'organisation' AND entity_id = ${org.orgId} ORDER BY occurred_at DESC LIMIT 1`;
    expect(a.summary).toMatch(/default turnaround .* 90/);
    await expect(updateOrganisation(org.admin, { name: " ", appName: "x", defaultTurnaroundMinutes: 0 }, null)).rejects.toThrow(/organisation's name/);
  });

  it("saves one section without touching the others", async () => {
    const one = await makeOrg();
    await updateOrganisation(one.admin, { name: "First", appName: "Kit", defaultTurnaroundMinutes: 45 }, { set: "data:image/png;base64,AAAA" });
    await updateOrganisation(one.admin, { name: "Second", appName: "Kit" }, null);
    await updateOrganisation(one.admin, { defaultTurnaroundMinutes: "0" }, null);
    expect(await getOrganisation(one.admin)).toMatchObject({ name: "Second", app_name: "Kit", default_turnaround_minutes: 0, logo_url: "data:image/png;base64,AAAA" });
    await expect(updateOrganisation(one.admin, { defaultTurnaroundMinutes: NaN }, null)).rejects.toThrow(/number of minutes/);
  });

  it("accepts real PNG/JPEG/WebP logos only, by content not by claimed type", async () => {
    const url = await logoToDataUrl(file(PNG));
    expect(url.startsWith("data:image/png;base64,")).toBe(true);
    await expect(logoToDataUrl({ ...file([0x3c, 0x73, 0x76, 0x67]), type: "image/png" })).rejects.toThrow(/PNG, JPEG or WebP/); // "<svg"
    await expect(logoToDataUrl(file(PNG, 300 * 1024))).rejects.toThrow(/200 KB/);
    await updateOrganisation(org.admin, { name: "St Example", appName: "Kit List", defaultTurnaroundMinutes: 90 }, { set: url });
    expect((await getOrganisation(org.admin)).logo_url).toBe(url);
    await updateOrganisation(org.admin, { name: "St Example", appName: "Kit List", defaultTurnaroundMinutes: 90 }, null); // keeps logo
    expect((await getOrganisation(org.admin)).logo_url).toBe(url);
    await updateOrganisation(org.admin, { name: "St Example", appName: "Kit List", defaultTurnaroundMinutes: 90 }, { remove: true });
    expect((await getOrganisation(org.admin)).logo_url).toBeNull();
  });
});
