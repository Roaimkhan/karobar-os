import { NextResponse } from "next/server";

import { requireTenant, assertCanMutate } from "@/lib/tenancy";
import { toPublicError, AppError } from "@/lib/errors";
import {
  appBaseUrl,
  buildAuthorizeUrl,
  createOAuthState,
  normalizeShopDomain,
  shopifyOAuthConfigured,
} from "@/lib/shopify/oauth";

/**
 * GET /api/v1/shopify/install?shop=my-shop.myshopify.com
 *
 * Starts the OAuth authorization code grant. The shop must be a canonical
 * `*.myshopify.com` host; anything else is rejected before we talk to Shopify.
 */
export const dynamic = "force-dynamic";

/** Merchant-facing copy for a failed install. Never includes upstream detail. */
function messageFor(code: string): string {
  switch (code) {
    case "shopify_oauth_not_configured":
      return "Shopify OAuth is not configured on this deployment.";
    case "invalid_shop":
      return "That does not look like a Shopify store address. Use your-store.myshopify.com.";
    case "unauthorized":
    case "unauthenticated":
      return "Your session expired. Sign in again and retry.";
    default:
      return "Something went wrong while starting the connection. Please try again.";
  }
}

function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) =>
    ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c] as string,
  );
}

/**
 * A popup is a navigation target: it must show something a merchant can read and
 * must report the failure to the opener so the dashboard stops waiting.
 */
function htmlError(message: string, code: string, status: number, requestId: string): Response {
  const html = `<!doctype html><html><head><meta charset="utf-8"><title>Could not connect</title>
<meta name="viewport" content="width=device-width,initial-scale=1">
<style>
 body{font-family:ui-sans-serif,system-ui,sans-serif;background:#faf7f2;color:#4a4038;
      display:grid;place-items:center;min-height:100vh;margin:0;padding:24px;text-align:center}
 button{margin-top:18px;padding:10px 18px;border-radius:8px;border:1px solid #d9cfc2;
      background:#fff;font:inherit;cursor:pointer}
</style></head><body><div>
 <p style="font-size:17px;margin:0 0 6px">Could not connect to Shopify</p>
 <p style="font-size:13px;opacity:.75;margin:0">${escapeHtml(message)}</p>
 <button onclick="window.close()">Close</button>
</div>
<script>
 try {
   if (window.opener && window.opener !== window) {
     window.opener.postMessage(
       { type: "karobar:shopify", status: "error", reason: ${JSON.stringify(code)} },
       window.location.origin
     );
   }
 } catch (e) {}
</script></body></html>`;
  return new Response(html, {
    status,
    headers: { "content-type": "text/html; charset=utf-8", "X-Request-Id": requestId },
  });
}

export async function GET(req: Request) {
  const requestId = crypto.randomUUID();
  const url = new URL(req.url);
  const isPopup = url.searchParams.get("popup") === "1";
  let htmlFallback = isPopup;

  try {
    const tenant = await requireTenant();
    assertCanMutate(tenant);

    if (!shopifyOAuthConfigured()) {
      throw new AppError(
        "shopify_oauth_not_configured",
        503,
        "Shopify OAuth is not configured. Add SHOPIFY_API_KEY and SHOPIFY_API_SECRET, or connect with an Admin API token.",
      );
    }

    const shopDomain = normalizeShopDomain(url.searchParams.get("shop") ?? "");
    if (!shopDomain) {
      throw new AppError("invalid_shop", 422, "Enter your store address, e.g. my-shop.myshopify.com");
    }

    const base = appBaseUrl(
      req.url,
      req.headers.get("x-forwarded-host"),
      req.headers.get("x-forwarded-proto"),
      req.headers.get("host"),
    );

    const state = await createOAuthState({
      orgId: tenant.orgId,
      userId: tenant.userId,
      shopDomain,
      returnTo: url.searchParams.get("return_to") ?? "/dashboard",
    });

    const authorizeUrl = buildAuthorizeUrl({
      shopDomain,
      state,
      redirectUri: `${base}/api/v1/shopify/callback`,
    });

    return NextResponse.redirect(authorizeUrl, {
      status: 302,
      headers: { "X-Request-Id": requestId },
    });
  } catch (err) {
    const { status, body } = toPublicError(err, requestId);

    // requireTenant throws before the popup flag check below, so handle the
    // navigation case here too — otherwise a signed-out merchant sees raw JSON
    // in the popup window and the opener waits forever.
    const authCode = (body as { error?: { code?: string } })?.error?.code;
    if (htmlFallback && (status === 401 || status === 403 || authCode === "unauthenticated" || authCode === "unauthorized")) {
      return htmlError(messageFor(authCode ?? "unauthenticated"), authCode ?? "unauthenticated", status, requestId);
    }
    const code = (body as { error?: { code?: string } })?.error?.code ?? "install_error";
    const message = messageFor(code);

    // This route is a top-level navigation target for the popup, so failures must
    // be a readable page that can report back to the opener — not raw JSON.
    if (isPopup) return htmlError(message, code, status, requestId);

    return NextResponse.json(body, { status });
  }
}
