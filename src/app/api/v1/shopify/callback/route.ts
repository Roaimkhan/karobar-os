import { NextResponse } from "next/server";

import { createClient } from "@/lib/supabase/server";
import { toPublicError, AppError } from "@/lib/errors";
import {
  completeOAuthInstall,
  consumeOAuthState,
  exchangeCodeForToken,
  normalizeShopDomain,
  recordFailure,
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
 * Every terminal outcome is ALSO written to the database (`connection_attempts`
 * plus `stores.last_error`) before the redirect. The redirect carries only a
 * short code; the database carries the explanation. Vercel request logs on this
 * plan are platform noise and expire, so they are never the source of truth.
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

  // Known as soon as the state row is read; used to attribute a failure.
  let orgId: string | null = null;
  let userId: string | null = null;
  let shop: string | null = null;

  async function fail(code: string, detail: string) {
    if (orgId) {
      await recordFailure({
        orgId,
        userId,
        shopDomain: shop ?? normalizeShopDomain(url.searchParams.get("shop") ?? "") ?? "unknown.myshopify.com",
        grant: "authorization_code",
        code,
        detail,
        requestId,
      });
    }
    return failure(origin, code);
  }

  try {
    const secret = process.env.SHOPIFY_API_SECRET;
    if (!secret) return failure(origin, "oauth_not_configured");

    // 1. Signature
    if (!verifyOAuthHmac(url.searchParams, secret)) {
      return failure(origin, "hmac_failed");
    }

    // 2. Canonical shop, and it must match the state we issued.
    shop = normalizeShopDomain(url.searchParams.get("shop") ?? "");
    if (!shop) return failure(origin, "invalid_shop");

    // The merchant pressed "Cancel" on Shopify's approval screen. That is a
    // normal outcome, not an error — report it so the popup can say so.
    if (url.searchParams.get("error")) {
      return failure(origin, "access_denied");
    }

    const code = url.searchParams.get("code");
    const state = url.searchParams.get("state");
    if (!code || !state) return failure(origin, "missing_params");

    // 3. Single-use state. Before this point we cannot attribute a failure to a
    //    tenant, so those three paths stay redirect-only by necessity.
    const stateRow = await consumeOAuthState(state);
    orgId = stateRow.orgId;
    userId = stateRow.userId;

    if (stateRow.shopDomain !== shop) {
      return fail(
        "shop_mismatch",
        `The install started for ${stateRow.shopDomain} but Shopify returned ${shop}.`,
      );
    }

    // 4. The session must still belong to the org that started the install.
    const supabase = await createClient();
    const {
      data: { user },
    } = await supabase.auth.getUser();
    if (!user || user.id !== stateRow.userId) {
      return fail(
        "session_mismatch",
        "The browser session that finished the install was not the one that started it.",
      );
    }

    // 5. Exchange + persist (org comes from the state row, not the query).
    let token: Awaited<ReturnType<typeof exchangeCodeForToken>>;
    try {
      token = await exchangeCodeForToken({ shopDomain: shop, code });
    } catch (exchangeErr) {
      const code2 = exchangeErr instanceof AppError ? exchangeErr.code : "oauth_exchange_failed";
      return fail(
        code2,
        "Shopify rejected the authorization code. The usual cause is a client secret that does not match this app, or a code that was already used.",
      );
    }

    await completeOAuthInstall({
      orgId: stateRow.orgId,
      userId: stateRow.userId,
      shopDomain: shop,
      token,
      requestId,
    });

    return finish(origin, { ok: true, shop });
  } catch (err) {
    if (err instanceof AppError) {
      // completeOAuthInstall already persisted its own failure; recording again
      // here would double-count. Only the pre-state failures need this branch.
      if (!orgId) return failure(origin, err.code);
      return failure(origin, err.code);
    }
    const { status } = toPublicError(err, requestId);
    return fail(
      status === 500 ? "install_failed" : "install_error",
      (err as Error)?.message ?? "Unexpected failure completing the install",
    );
  }
}
