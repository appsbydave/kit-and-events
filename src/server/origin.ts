import "server-only";
import { headers } from "next/headers";

/** Public address of this app, used in links that leave it (labels). */
export async function appOrigin() {
  if (process.env.APP_URL) return process.env.APP_URL;
  const h = await headers();
  return `${h.get("x-forwarded-proto") ?? "https"}://${h.get("x-forwarded-host") ?? h.get("host")}`;
}
