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

export async function GET(req: Request) {
  const requestId = crypto.randomUUID();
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

    const url = new URL(req.url);
    const shopDomain = normalizeShopDomain(url.searchParams.get("shop") ?? "");
    if (!shopDomain) {
      throw new AppError("invalid_shop", 422, "Enter your store address, e.g. my-shop.myshopify.com");
    }

    const base = appBaseUrl(
      req.url,
      req.headers.get("x-forwarded-host"),
      req.headers.get("x-forwarded-proto"),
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
    return NextResponse.json(body, { status });
  }
}
