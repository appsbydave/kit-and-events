import { NextResponse, type NextRequest } from "next/server";

/**
 * Optimistic check only: redirect visitors without a session cookie to /login.
 * Real authentication/authorisation happens on the server in every page and action.
 */
export function proxy(req: NextRequest) {
  if (!req.cookies.has("ke_session")) {
    const url = new URL("/login", req.url);
    url.searchParams.set("next", req.nextUrl.pathname + req.nextUrl.search);
    return NextResponse.redirect(url);
  }
  return NextResponse.next();
}

export const config = {
  matcher: ["/((?!login|_next/static|_next/image|favicon.ico|api/health).*)"],
};
