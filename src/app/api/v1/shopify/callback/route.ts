import { NextResponse } from "next/server";

import { createClient } from "@/lib/supabase/server";
import { toPublicError, AppError } from "@/lib/errors";
import {
  completeOAuthInstall,
  consumeOAuthState,
  exchangeCodeForToken,
  normalizeShopDomain,
  verifyOAuthHmac,
} from "@/lib/shopify/oauth";

/**
 * GET /api/v1/shopify/callback
 *
 * Order of checks is deliberate and must not be reordered:
 *   1. HMAC verify the query string (proves Shopify sent it)
 *   2. normalise + canonicalise `shop`, and require it to match the state row
 *   3. consume single-use `state` (expires in 15 minutes)
 *   4. exchange the code for an expiring token
 *   5. bind the store to the ORG FROM THE STATE — never from the query string
 *
 * Failures redirect to the dashboard with a short code; details go to the log,
 * never into the URL.
 */
export const dynamic = "force-dynamic";

/**
 * Both outcomes land on /shopify/complete, which messages the opener popup and
 * closes it (or redirects to the dashboard when there is no opener). A bare
 * dashboard redirect cannot do that, so the popup would never report back.
 */
function finish(
  origin: string,
  params: { ok: boolean; shop?: string | null; reason?: string },
) {
  const qs = new URLSearchParams();
  if (params.ok) {
    qs.set("ok", "1");
    if (params.shop) qs.set("shop", params.shop);
  } else {
    qs.set("reason", params.reason ?? "install_error");
  }
  return NextResponse.redirect(`${origin}/shopify/complete?${qs.toString()}`, { status: 302 });
}

function failure(origin: string, code: string) {
  return finish(origin, { ok: false, reason: code });
}

export async function GET(req: Request) {
  const requestId = crypto.randomUUID();
  const url = new URL(req.url);
  const origin = `${url.protocol}//${req.headers.get("host") ?? url.host}`;

  try {
    const secret = process.env.SHOPIFY_API_SECRET;
    if (!secret) return failure(origin, "oauth_not_configured");

    // 1. Signature
    if (!verifyOAuthHmac(url.searchParams, secret)) {
      return failure(origin, "hmac_failed");
    }

    // 2. Canonical shop, and it must match the state we issued.
    const shop = normalizeShopDomain(url.searchParams.get("shop") ?? "");
    if (!shop) return failure(origin, "invalid_shop");

    // The merchant pressed "Cancel" on Shopify's approval screen. That is a
    // normal outcome, not an error — report it so the popup can say so.
    if (url.searchParams.get("error")) {
      return failure(origin, "access_denied");
    }

    const code = url.searchParams.get("code");
    const state = url.searchParams.get("state");
    if (!code || !state) return failure(origin, "missing_params");

    // 3. Single-use state
    const stateRow = await consumeOAuthState(state);
    if (stateRow.shopDomain !== shop) return failure(origin, "shop_mismatch");

    // 4. The session must still belong to the org that started the install.
    const supabase = await createClient();
    const {
      data: { user },
    } = await supabase.auth.getUser();
    if (!user || user.id !== stateRow.userId) return failure(origin, "session_mismatch");

    // 5. Exchange + persist (org comes from the state row, not the query).
    const token = await exchangeCodeForToken({ shopDomain: shop, code });
    await completeOAuthInstall({
      orgId: stateRow.orgId,
      userId: stateRow.userId,
      shopDomain: shop,
      token,
    });

    return finish(origin, { ok: true, shop });
  } catch (err) {
    if (err instanceof AppError) return failure(origin, err.code);
    const { status } = toPublicError(err, requestId);
    return failure(origin, status === 500 ? "install_failed" : "install_error");
  }
}
