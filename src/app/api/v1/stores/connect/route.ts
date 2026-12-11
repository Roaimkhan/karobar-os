import { NextResponse } from "next/server";
import { z } from "zod";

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
 * POST /api/v1/stores/connect
 *
 * The mobile equivalent of the dashboard's connect button. It does NOT accept a
 * token — the token-paste path was removed from the product, and accepting one
 * here would be a second, unapproved way into a merchant's store.
 *
 * Instead it starts the same authorization-code grant the popup uses:
 *
 *   1. tenant comes from the session (never the body),
 *   2. the shop handle is validated to `*.myshopify.com`,
 *   3. a single-use, 15-minute state row is written, bound to org + user + shop,
 *   4. the client opens `authorize_url` in a system browser,
 *   5. Shopify returns to /api/v1/shopify/callback, which binds the store to the
 *      org recorded in the state row — never to anything the client sends.
 *
 * The client learns the outcome by re-reading /api/v1/capabilities (which judges
 * `connected` on the presence of a credential, not on a status string).
 *
 * Headers: Cookie: sb session.
 */
export const dynamic = "force-dynamic";

const Body = z.object({
  shop_domain: z
    .string()
    .trim()
    .toLowerCase()
    .transform((v) => v.replace(/^https?:\/\//, "").replace(/\/.*$/, ""))
    .refine((v) => /^[a-z0-9][a-z0-9-]*\.myshopify\.com$/.test(v), "Invalid Shopify store handle"),
});

export async function POST(req: Request) {
  const requestId = crypto.randomUUID();

  try {
    const tenant = await requireTenant();
    assertCanMutate(tenant);

    if (!shopifyOAuthConfigured()) {
      throw new AppError(
        "shopify_oauth_not_configured",
        503,
        "Shopify is not configured on this deployment.",
      );
    }

    const raw = await req.json().catch(() => null);
    const parsed = Body.safeParse(raw);
    if (!parsed.success) {
      throw new AppError("invalid_body", 422, parsed.error.issues[0]?.message ?? "Invalid request body");
    }

    const shopDomain = normalizeShopDomain(parsed.data.shop_domain);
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
      returnTo: "/dashboard",
    });

    const authorizeUrl = buildAuthorizeUrl({
      shopDomain,
      state,
      redirectUri: `${base}/api/v1/shopify/callback`,
    });

    return NextResponse.json(
      {
        data: {
          shop_domain: shopDomain,
          authorize_url: authorizeUrl,
          redirect_uri: `${base}/api/v1/shopify/callback`,
          // The state row expires in 15 minutes; the client should not retry a
          // stale URL, it should call this endpoint again.
          state_expires_in_seconds: 900,
          // Nothing is connected until Shopify redirects back and the callback
          // succeeds. Saying so prevents a client from showing a green tick here.
          status: "pending_merchant_approval",
        },
        request_id: requestId,
      },
      { status: 201, headers: { "Cache-Control": "no-store", "X-Request-Id": requestId } },
    );
  } catch (err) {
    const { status, body } = toPublicError(err, requestId);
    return NextResponse.json(body, { status });
  }
}
