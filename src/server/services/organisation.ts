/**
 * Organisation settings and branding. The logo is stored inline as a small
 * data URL (PNG, JPEG or WebP, up to 200 KB) so no file storage is needed;
 * SVG is refused because it can carry script.
 */
import { z } from "zod";
import { sql as rootSql } from "@/server/db";
import { DomainError } from "@/server/errors";
import type { Actor } from "./inventory";
import { audit } from "./reservations";

export const LOGO_MAX_BYTES = 200 * 1024;
const LOGO_TYPES = ["image/png", "image/jpeg", "image/webp"];

const Settings = z.object({
  name: z.string().trim().min(1, "Enter the organisation's name.").max(120),
  appName: z.string().trim().min(1, "Enter a name for the app.").max(60),
  defaultTurnaroundMinutes: z.coerce.number({ error: "Enter a number of minutes." }).int("Turnaround is whole minutes.").min(0).max(10080),
}).partial();

export async function getOrganisation(actor: Actor, sql = rootSql) {
  const [o] = await sql<{ name: string; app_name: string; logo_url: string | null; default_turnaround_minutes: number; is_demo: boolean }[]>`
    SELECT name, app_name, logo_url, default_turnaround_minutes, is_demo FROM organisations WHERE id = ${actor.organisationId}`;
  return o;
}

/** Turn an uploaded image into a data URL, checking its real type from its first bytes. */
export async function logoToDataUrl(file: { type: string; size: number; arrayBuffer(): Promise<ArrayBuffer> }) {
  if (file.size > LOGO_MAX_BYTES) throw new DomainError("The logo must be 200 KB or smaller.");
  const buf = Buffer.from(await file.arrayBuffer());
  const sniffed =
    buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) ? "image/png"
    : buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff ? "image/jpeg"
    : buf.subarray(0, 4).toString("ascii") === "RIFF" && buf.subarray(8, 12).toString("ascii") === "WEBP" ? "image/webp"
    : null;
  if (!sniffed || !LOGO_TYPES.includes(sniffed)) throw new DomainError("The logo must be a PNG, JPEG or WebP image.");
  return `data:${sniffed};base64,${buf.toString("base64")}`;
}

/** Each section of Settings saves only its own fields; anything left out of `raw` keeps its value. */
export async function updateOrganisation(
  actor: Actor,
  raw: unknown,
  logo: { set: string } | { remove: true } | null,
  sql = rootSql,
) {
  const v = Settings.parse(raw);
  const before = await getOrganisation(actor, sql);
  const logoUrl = logo === null ? before.logo_url : "remove" in logo ? null : logo.set;
  await sql`UPDATE organisations SET name = coalesce(${v.name ?? null}, name), app_name = coalesce(${v.appName ?? null}, app_name),
            default_turnaround_minutes = coalesce(${v.defaultTurnaroundMinutes ?? null}::int, default_turnaround_minutes),
            logo_url = CASE WHEN ${logo === null} THEN logo_url ELSE ${logoUrl}::text END, updated_at = now() WHERE id = ${actor.organisationId}`;
  const changes: string[] = [];
  if (v.name !== undefined && before.name !== v.name) changes.push(`name "${before.name}" → "${v.name}"`);
  if (v.appName !== undefined && before.app_name !== v.appName) changes.push(`app name → "${v.appName}"`);
  if (v.defaultTurnaroundMinutes !== undefined && before.default_turnaround_minutes !== v.defaultTurnaroundMinutes) changes.push(`default turnaround ${before.default_turnaround_minutes} → ${v.defaultTurnaroundMinutes} min`);
  if (logoUrl !== before.logo_url) changes.push(logoUrl ? "logo updated" : "logo removed");
  await audit(sql, actor, "organisation", actor.organisationId, "organisation.update", changes.length ? `Settings changed: ${changes.join("; ")}` : "Settings saved (no changes)");
}
