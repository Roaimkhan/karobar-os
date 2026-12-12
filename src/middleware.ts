import { createServerClient } from "@supabase/ssr";
import { NextResponse, type NextRequest } from "next/server";

/**
 * Session refresh + coarse route protection.
 *
 * Authorisation decisions are NOT made here — every route handler and server
 * component re-checks via requireTenant(). Middleware only keeps the session
 * cookie fresh and bounces anonymous visitors away from app pages.
 */
export async function middleware(request: NextRequest) {
  let response = NextResponse.next({ request });

  const supabase = createServerClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    {
      cookies: {
        getAll() {
          return request.cookies.getAll();
        },
        setAll(cookiesToSet) {
          cookiesToSet.forEach(({ name, value }) => request.cookies.set(name, value));
          response = NextResponse.next({ request });
          cookiesToSet.forEach(({ name, value, options }) =>
            response.cookies.set(name, value, options),
          );
        },
      },
    },
  );

  const {
    data: { user },
  } = await supabase.auth.getUser();

  const path = request.nextUrl.pathname;
  const isPublic =
    path.startsWith("/login") ||
    path.startsWith("/auth") ||
    path.startsWith("/api/v1/health") ||
    // Public auth capabilities for the login screen + mobile client. Static
    // flags only — it performs no database or session lookup.
    path === "/api/v1/auth/config" ||
    // The popup's terminal page. It must always render: it is what messages the
    // opener and closes the window. If it were gated, a lapsed session would leave
    // a login page in the popup and the dashboard waiting forever.
    path === "/shopify/complete" ||
    // Meta and Shopify both require a publicly reachable privacy policy and a
    // documented data-deletion path before an app can leave Development mode.
    // Gating these behind a login made the app un-reviewable.
    path === "/privacy" ||
    path === "/data-deletion" ||
    // Shopify redirects the merchant's browser here with a signed query string.
    // The handler verifies HMAC + single-use state + session itself and redirects
    // with a short error code, so middleware must not intercept it with JSON.
    path === "/api/v1/shopify/callback";

  if (!user && !isPublic) {
    // The connect popup is a navigation target, not an API client. A JSON 401
    // renders as raw text in the window and never tells the opener to stop
    // waiting, so send it to the terminal page, which reports and closes.
    if (path === "/api/v1/shopify/install" && request.nextUrl.searchParams.get("popup") === "1") {
      const url = request.nextUrl.clone();
      url.pathname = "/shopify/complete";
      url.search = "?reason=session_expired";
      return NextResponse.redirect(url);
    }

    // API clients (including the future mobile app) get a machine-readable 401,
    // never an HTML login redirect.
    if (path.startsWith("/api/")) {
      return NextResponse.json(
        {
          error: {
            code: "unauthenticated",
            message: "Sign in required",
            requestId: crypto.randomUUID(),
          },
        },
        { status: 401 },
      );
    }
    const url = request.nextUrl.clone();
    url.pathname = "/login";
    url.searchParams.set("next", path);
    return NextResponse.redirect(url);
  }

  if (user && path === "/login") {
    const url = request.nextUrl.clone();
    url.pathname = "/dashboard";
    url.search = "";
    return NextResponse.redirect(url);
  }

  return response;
}

export const config = {
  matcher: ["/((?!_next/static|_next/image|favicon.ico|.*\\.(?:svg|png|jpg|jpeg|webp)$).*)"],
};
