import { redirect } from "next/navigation";
import { getCurrentUser } from "@/server/auth/session";
import { resolveCode } from "@/server/services/scan";

/** Short link in a printed label's QR code. Equipment opens its page; tags and shelves open Scan, which can put things away. */
export async function GET(_req: Request, { params }: RouteContext<"/S/[n]">) {
  const { n } = await params;
  const user = await getCurrentUser();
  if (!user) redirect(`/login?next=${encodeURIComponent(`/S/${n}`)}`);
  const r = await resolveCode(user, `S:${n}`);
  redirect(r.type === "product" ? `/inventory/${r.productId}` : `/scan?c=${encodeURIComponent(`S:${n}`)}`);
}
