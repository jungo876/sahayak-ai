import { createServerClient } from "@supabase/ssr";
import { NextResponse, type NextRequest } from "next/server";
import { sanitizeRequestId } from "@/server/observability/context";

/**
 * Runs before page routes:
 *  1. Assigns a request id (propagated as x-request-id) for log correlation.
 *  2. Refreshes the Supabase session cookie (rotating refresh tokens).
 *  3. Redirects unauthenticated visitors away from protected pages.
 *
 * This is a UX guard only. Every API route and server component re-verifies the
 * session and tenant membership on the server (never trust the proxy alone).
 */
const PROTECTED = ["/dashboard", "/admin", "/onboarding", "/reset-password", "/invite"];

export async function proxy(request: NextRequest) {
  // Same rule as API routes: a client-supplied id is kept only if it looks safe, so it
  // cannot inject arbitrary text into logs or response headers.
  const requestId = sanitizeRequestId(request.headers.get("x-request-id"));
  const requestHeaders = new Headers(request.headers);
  requestHeaders.set("x-request-id", requestId);

  let response = NextResponse.next({ request: { headers: requestHeaders } });

  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  let authenticated = false;
  if (url && key) {
    const supabase = createServerClient(url, key, {
      cookies: {
        getAll() {
          return request.cookies.getAll();
        },
        setAll(list) {
          for (const { name, value } of list) request.cookies.set(name, value);
          response = NextResponse.next({ request: { headers: requestHeaders } });
          for (const { name, value, options } of list) response.cookies.set(name, value, options);
        },
      },
    });
    const { data } = await supabase.auth.getClaims();
    authenticated = Boolean(data?.claims?.sub);
  }

  const path = request.nextUrl.pathname;
  if (!authenticated && PROTECTED.some((p) => path === p || path.startsWith(`${p}/`))) {
    const login = request.nextUrl.clone();
    login.pathname = "/login";
    login.search = `?next=${encodeURIComponent(path + request.nextUrl.search)}`;
    const redirect = NextResponse.redirect(login);
    redirect.headers.set("x-request-id", requestId);
    return redirect;
  }
  if (authenticated && (path === "/login" || path === "/register")) {
    const dash = request.nextUrl.clone();
    dash.pathname = "/dashboard";
    dash.search = "";
    return NextResponse.redirect(dash);
  }

  response.headers.set("x-request-id", requestId);
  return response;
}

export const config = {
  matcher: [
    // Pages only: skip API routes (they authenticate themselves), static assets, the
    // public widget and image optimisation.
    "/((?!api|_next/static|_next/image|widget|embed\\.js|favicon\\.ico|robots\\.txt|sitemap\\.xml|.*\\.(?:png|jpg|jpeg|svg|webp|ico|css|js|txt)$).*)",
  ],
};
