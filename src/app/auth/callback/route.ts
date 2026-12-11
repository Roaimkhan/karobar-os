import { NextResponse, type NextRequest } from "next/server";
import { createClient } from "@/lib/supabase/server";

/**
 * OAuth / PKCE callback — used by Google sign-in (and any future provider).
 *
 * Email magic links are no longer part of the product, so `token_hash` handling
 * is gone: it was the only consumer of Supabase email delivery. `?code=` is the
 * standard OAuth PKCE exchange.
 *
 * Only same-origin relative redirects are honoured, so this endpoint can never
 * be used as an open redirect.
 */
function safeOrigin(request: NextRequest): string {
  // In sandboxed previews the forwarded host can be a bare IP (e.g. 0.0.0.0),
  // which would drop the visitor's session cookie on the wrong host. Prefer the
  // host the browser actually asked for when the forwarded one isn't routable.
  const forwarded = request.headers.get("x-forwarded-host");
  const direct = request.headers.get("host");
  const isPlaceholder = (h: string | null) => !h || /^(0\.0\.0\.0|127\.0\.0\.1|\[::1?\])(:\d+)?$/.test(h);
  const host = isPlaceholder(forwarded) ? direct : forwarded ?? direct;

  // Behind Vercel's proxy (and our preview environment) request.url can carry the
  // bind address instead of the public host, so build the base from forwarded
  // headers and fall back to APP_URL. Only http(s) origins are ever produced.
  const proto =
    request.headers.get("x-forwarded-proto") ?? (host?.startsWith("localhost") ? "http" : "https");

  if (host && /^[a-zA-Z0-9.\-]+(:\d+)?$/.test(host)) {
    return `${proto === "http" ? "http" : "https"}://${host}`;
  }
  if (process.env.APP_URL) return process.env.APP_URL.replace(/\/$/, "");
  return new URL(request.url).origin;
}

export async function GET(request: NextRequest) {
  const { searchParams } = new URL(request.url);
  const origin = safeOrigin(request);
  const code = searchParams.get("code");
  const oauthError = searchParams.get("error_description") ?? searchParams.get("error");

  const rawNext = searchParams.get("next") ?? "/dashboard";
  const next = rawNext.startsWith("/") && !rawNext.startsWith("//") ? rawNext : "/dashboard";

  if (oauthError) {
    return NextResponse.redirect(`${origin}/login?error=oauth_failed`);
  }

  if (!code) {
    return NextResponse.redirect(`${origin}/login?error=oauth_failed`);
  }

  const supabase = await createClient();
  const { error } = await supabase.auth.exchangeCodeForSession(code);

  if (error) {
    return NextResponse.redirect(`${origin}/login?error=oauth_failed`);
  }

  return NextResponse.redirect(`${origin}${next}`);
}
