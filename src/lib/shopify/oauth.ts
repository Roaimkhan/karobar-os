import "server-only";

import { randomBytes } from "node:crypto";
import { adminClient } from "@/lib/supabase/admin";
import { AppError } from "@/lib/errors";
import { storeCredential } from "./credentials";
import { getShopifyClient } from "./index";
import { normalizeShopDomain, verifyOAuthHmac } from "./hmac";

export { normalizeShopDomain, verifyOAuthHmac, buildHmacMessage } from "./hmac";

/**
 * Shopify OAuth (authorization code grant).
 *
 * Defences implemented here:
 *  - `state` is a 32-byte random value stored server-side, single-use, 15-minute
 *    expiry, bound to the org AND the shop domain. An attacker cannot replay a
 *    callback into another tenant.
 *  - Every callback is HMAC-verified (Shopify signs the query string with the app
 *    secret) using a timing-safe comparison.
 *  - The shop host is validated to the canonical `*.myshopify.com` shape AFTER
 *    HMAC verification, and must equal the shop recorded against the state — a
 *    valid signature for a different shop cannot be swapped in.
 *  - `expiring=1` requests an expiring offline token plus refresh token.
 */

/**
 * Scopes are configurable because Shopify rejects an install whose requested
 * scopes are wider than the app version's configured access — and `read_orders`
 * is a *protected* scope that needs separate Shopify approval. Asking for it
 * before it is granted makes the install fail with "the app may not be available
 * for this store", which reads like a permissions problem on the merchant's side.
 *
 * The default is deliberately lean: everything the listing + publish loop needs,
 * nothing more. Add `read_orders` via SHOPIFY_SCOPES only after the app has
 * protected-customer-data access approved.
 */
export const DEFAULT_SCOPES = [
  "read_products",
  "write_products",
  "read_inventory",
  "write_inventory",
  "read_publications",
  "write_publications",
];

/** Scopes sent on the authorize URL. Never includes an unapproved protected scope by default. */
export const OAUTH_SCOPES = (
  process.env.SHOPIFY_SCOPES?.split(",").map((s) => s.trim()).filter(Boolean).length
    ? process.env.SHOPIFY_SCOPES!.split(",").map((s) => s.trim()).filter(Boolean)
    : DEFAULT_SCOPES
).join(",");

export function shopifyOAuthConfigured(): boolean {
  return Boolean(process.env.SHOPIFY_API_KEY?.trim() && process.env.SHOPIFY_API_SECRET?.trim());
}

export function appBaseUrl(
  requestUrl: string,
  forwardedHost: string | null,
  forwardedProto: string | null,
  hostHeader: string | null = null,
): string {
  const reqUrl = new URL(requestUrl);
  const LOOPBACK = /^(localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\])(:\d+)?$/;

  // Local development: the server binds 0.0.0.0, so request.url can carry the
  // bind address rather than the host the browser typed. Prefer the Host header.
  // Without this, redirect_uri becomes http://0.0.0.0:3000/... which Shopify
  // rejects, and APP_URL would send a local test to the remote deployment.
  if (LOOPBACK.test(reqUrl.host) || LOOPBACK.test(reqUrl.hostname)) {
    const browserHost = hostHeader && !/^0\.0\.0\.0/.test(hostHeader) ? hostHeader : reqUrl.host;
    return `http://${browserHost}`;
  }

  // Production: APP_URL is authoritative — it pins the canonical domain and must
  // match the redirect URL registered with Shopify.
  if (process.env.APP_URL?.startsWith("http")) return process.env.APP_URL.replace(/\/$/, "");

  // On Vercel the request host is the *deployment* host (karobar-abc123-....vercel.app)
  // for previews and even some production hits. Baking that into redirect_uri breaks
  // OAuth two ways: it is not in the app's allowed redirection list, and preview
  // deployment URLs are not stable. Pin the project's production domain instead.
  const prodHost = process.env.VERCEL_PROJECT_PRODUCTION_URL;
  if (process.env.VERCEL && prodHost) return `https://${prodHost}`;

  if (forwardedHost && !/^(0\.0\.0\.0|127\.0\.0\.1)/.test(forwardedHost)) {
    return `${forwardedProto === "http" ? "http" : "https"}://${forwardedHost}`;
  }

  return reqUrl.origin;
}

export async function createOAuthState(params: {
  orgId: string;
  userId: string;
  shopDomain: string;
  returnTo: string;
}): Promise<string> {
  const db = adminClient();
  const state = randomBytes(32).toString("hex");

  const { error } = await db.from("shopify_oauth_states").insert({
    state,
    org_id: params.orgId,
    user_id: params.userId,
    shop_domain: params.shopDomain,
    return_to: params.returnTo.startsWith("/") ? params.returnTo : "/dashboard",
  });

  if (error) throw new AppError("oauth_state_failed", 500, "Could not start the Shopify install");
  return state;
}

export async function consumeOAuthState(state: string): Promise<{
  orgId: string;
  userId: string;
  shopDomain: string;
  returnTo: string;
}> {
  const db = adminClient();

  // Single-use: mark consumed only if still unconsumed and unexpired.
  const { data: row } = await db
    .from("shopify_oauth_states")
    .update({ consumed_at: new Date().toISOString() })
    .eq("state", state)
    .is("consumed_at", null)
    .gt("expires_at", new Date().toISOString())
    .select("org_id, user_id, shop_domain, return_to")
    .maybeSingle();

  if (!row) throw new AppError("oauth_state_invalid", 400, "This install link is invalid or has expired.");

  return {
    orgId: row.org_id,
    userId: row.user_id,
    shopDomain: row.shop_domain,
    returnTo: row.return_to,
  };
}

export function buildAuthorizeUrl(params: { shopDomain: string; state: string; redirectUri: string }): string {
  const url = new URL(`https://${params.shopDomain}/admin/oauth/authorize`);
  url.searchParams.set("client_id", process.env.SHOPIFY_API_KEY!);
  url.searchParams.set("scope", OAUTH_SCOPES);
  url.searchParams.set("redirect_uri", params.redirectUri);
  url.searchParams.set("state", params.state);
  // Ask for an expiring offline token (with refresh token) rather than a
  // permanent one — smaller blast radius if it ever leaks.
  url.searchParams.set("expiring", "1");
  return url.toString();
}

export async function exchangeCodeForToken(params: {
  shopDomain: string;
  code: string;
}): Promise<{
  accessToken: string;
  refreshToken: string | null;
  accessTokenExpiresAt: string | null;
  refreshTokenExpiresAt: string | null;
  scopes: string[];
}> {
  const clientId = process.env.SHOPIFY_API_KEY;
  const clientSecret = process.env.SHOPIFY_API_SECRET;
  if (!clientId || !clientSecret) {
    throw new AppError("shopify_oauth_not_configured", 503, "Shopify OAuth is not configured on this server");
  }

  const res = await fetch(`https://${params.shopDomain}/admin/oauth/access_token`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json" },
    body: JSON.stringify({
      client_id: clientId,
      client_secret: clientSecret,
      code: params.code,
      expiring: 1,
    }),
    cache: "no-store",
  });

  if (!res.ok) {
    throw new AppError("oauth_exchange_failed", 400, "Shopify rejected the authorization code.");
  }

  const payload = (await res.json()) as {
    access_token: string;
    scope?: string;
    expires_in?: number;
    refresh_token?: string;
    refresh_token_expires_in?: number;
  };

  const now = Date.now();
  return {
    accessToken: payload.access_token,
    refreshToken: payload.refresh_token ?? null,
    accessTokenExpiresAt: payload.expires_in ? new Date(now + payload.expires_in * 1000).toISOString() : null,
    refreshTokenExpiresAt: payload.refresh_token_expires_in
      ? new Date(now + payload.refresh_token_expires_in * 1000).toISOString()
      : null,
    scopes: (payload.scope ?? "").split(",").map((s) => s.trim()).filter(Boolean),
  };
}

// ---------------------------------------------------------------------------
// Durable connection diagnostics
//
// Vercel request logs on this plan carry only platform noise and expire within
// hours, so a failed install must explain itself from the database alone. These
// two helpers are the only writers of `connection_attempts`, and they are called
// on every terminal path — success included, so "it worked once" is provable.
// ---------------------------------------------------------------------------

export type ConnectionGrant = "authorization_code" | "client_credentials" | "custom_token";

export async function recordConnectionAttempt(params: {
  orgId: string;
  userId: string | null;
  shopDomain: string;
  grant: ConnectionGrant;
  status: "started" | "succeeded" | "failed";
  code?: string | null;
  detail?: string | null;
  requestId?: string | null;
}): Promise<void> {
  try {
    await adminClient()
      .from("connection_attempts")
      .insert({
        org_id: params.orgId,
        user_id: params.userId,
        shop_domain: params.shopDomain,
        grant_type: params.grant,
        status: params.status,
        reason_code: params.code ?? null,
        // Never let a stack trace or upstream body land here; callers pass a
        // short merchant-readable sentence.
        reason_detail: params.detail ? params.detail.slice(0, 500) : null,
        request_id: params.requestId ?? null,
        resolved_at: params.status === "started" ? null : new Date().toISOString(),
      });
  } catch {
    // Diagnostics must never be the reason a connect fails.
  }
}

/** Persist a failure on the store row AND in the attempt log, then audit it. */
export async function recordFailure(params: {
  orgId: string;
  userId: string | null;
  shopDomain: string;
  grant: ConnectionGrant;
  code: string;
  detail: string;
  storeId?: string | null;
  requestId?: string | null;
}): Promise<void> {
  const db = adminClient();

  if (params.storeId) {
    try {
      await db
        .from("stores")
        .update({ connection_status: "error", last_error: `${params.code}: ${params.detail}`.slice(0, 500) })
        .eq("id", params.storeId)
        .eq("org_id", params.orgId);
    } catch {
      /* best effort */
    }
  }

  await recordConnectionAttempt({
    orgId: params.orgId,
    userId: params.userId,
    shopDomain: params.shopDomain,
    grant: params.grant,
    status: "failed",
    code: params.code,
    detail: params.detail,
    requestId: params.requestId,
  });

  try {
    await db.from("audit_log").insert({
      org_id: params.orgId,
      actor_type: "user",
      actor_id: params.userId,
      action: "store.connect_failed",
      entity_type: "store",
      entity_id: params.storeId ?? null,
      after: { shop_domain: params.shopDomain, grant: params.grant, code: params.code },
      metadata: { detail: params.detail.slice(0, 500), request_id: params.requestId ?? null },
    });
  } catch {
    /* best effort */
  }
}

async function recordSuccess(params: {
  orgId: string;
  userId: string | null;
  shopDomain: string;
  grant: ConnectionGrant;
  requestId?: string | null;
}): Promise<void> {
  await recordConnectionAttempt({
    orgId: params.orgId,
    userId: params.userId,
    shopDomain: params.shopDomain,
    grant: params.grant,
    status: "succeeded",
    requestId: params.requestId,
  });
}

/**
 * Persist the connection, sealing tokens, then prove it works.
 *
 * ORDER IS THE BUG FIX. The previous version upserted `connection_status:
 * "connected"` and *then* wrote the credential. When the credential write threw,
 * the store was already green — a merchant saw a connected store holding no
 * token, and the only trace of the failure was a redirect parameter and a log
 * line that expires. Now:
 *
 *   1. resolve/create the store row in a NON-connected state,
 *   2. write the sealed credential,
 *   3. probe Shopify with that credential,
 *   4. only then mark the store `connected` and stamp `last_verified_at`.
 *
 * Every failure is written to `stores.last_error` and `connection_attempts`
 * before it is rethrown, so diagnosis never depends on Vercel logs.
 */
export async function completeOAuthInstall(params: {
  orgId: string;
  userId: string;
  shopDomain: string;
  token: Awaited<ReturnType<typeof exchangeCodeForToken>>;
  requestId?: string;
}): Promise<{ storeId: string; shopName: string; shopCurrency: string | null }> {
  const db = adminClient();

  const { data: claimed } = await db
    .from("stores")
    .select("id, org_id")
    .eq("platform", "shopify")
    .eq("shop_domain", params.shopDomain)
    .maybeSingle();

  if (claimed && claimed.org_id !== params.orgId) {
    throw new AppError("store_claimed", 409, "This store is already connected to another workspace.");
  }

  // Step 1 — the row exists but is NOT connected yet. `error` is the honest
  // transient state: if the process dies between here and step 4, the merchant
  // sees a store that needs attention, not a green badge over nothing.
  const { data: store, error } = await db
    .from("stores")
    .upsert(
      {
        org_id: params.orgId,
        platform: "shopify",
        shop_domain: params.shopDomain,
        connection_status: "error",
        scopes: params.token.scopes,
        created_by: params.userId,
        last_error: "install_incomplete",
      },
      { onConflict: "org_id,shop_domain" },
    )
    .select("id")
    .single();

  if (error || !store) throw new AppError("store_save_failed", 500, "Could not save the store connection");

  const storeId = store.id;

  try {
    // Step 2 — the credential. If this throws, nothing downstream runs and the
    // store stays visibly unconnected.
    await storeCredential({
      storeId,
      accessToken: params.token.accessToken,
      authMode: "oauth",
      scopes: params.token.scopes,
      accessTokenExpiresAt: params.token.accessTokenExpiresAt,
      refreshToken: params.token.refreshToken,
      refreshTokenExpiresAt: params.token.refreshTokenExpiresAt,
    });

    // Step 3 — probe before claiming success. A token Shopify won't accept is
    // not a connection.
    let shopName = params.shopDomain.replace(/\.myshopify\.com$/, "");
    let shopCurrency: string | null = null;
    try {
      const client = await getShopifyClient({
        storeId,
        orgId: params.orgId,
        shopDomain: params.shopDomain,
      });
      const shop = await client.getShop();
      shopName = shop.name || shopName;
      shopCurrency = shop.currencyCode ?? null;
    } catch (probeErr) {
      await recordFailure({
        orgId: params.orgId,
        userId: params.userId,
        shopDomain: params.shopDomain,
        grant: "authorization_code",
        code: probeErr instanceof AppError ? probeErr.code : "verification_failed",
        detail: `Access was granted but Shopify would not accept the token: ${
          probeErr instanceof AppError ? probeErr.message : "verification failed"
        }`,
        storeId,
        requestId: params.requestId,
      });
      throw new AppError(
        "shopify_verification_failed",
        424,
        "Shopify granted access, but the new token was rejected when we tested it. Please try connecting again.",
      );
    }

    // Step 4 — now, and only now, the store is connected.
    const { error: markErr } = await db
      .from("stores")
      .update({
        connection_status: "connected",
        shop_name: shopName,
        shop_currency: shopCurrency,
        last_verified_at: new Date().toISOString(),
        last_error: null,
        scopes: params.token.scopes,
        created_by: params.userId,
      })
      .eq("id", storeId)
      .eq("org_id", params.orgId);

    if (markErr) {
      await recordFailure({
        orgId: params.orgId,
        userId: params.userId,
        shopDomain: params.shopDomain,
        grant: "authorization_code",
        code: "store_status_update_failed",
        detail: `Credential stored, but the store row could not be marked connected: ${markErr.message}`,
        storeId,
        requestId: params.requestId,
      });
      throw new AppError("store_save_failed", 500, "Could not finish saving the connection.");
    }

    await db.from("audit_log").insert({
      org_id: params.orgId,
      actor_type: "user",
      actor_id: params.userId,
      action: "store.oauth_installed",
      entity_type: "store",
      entity_id: storeId,
      after: {
        shop_domain: params.shopDomain,
        scopes: params.token.scopes,
        expiring: Boolean(params.token.accessTokenExpiresAt),
        verified: true,
      },
      metadata: { request_id: params.requestId ?? null },
    });

    await recordSuccess({
      orgId: params.orgId,
      userId: params.userId,
      shopDomain: params.shopDomain,
      grant: "authorization_code",
      requestId: params.requestId,
    });

    return { storeId, shopName, shopCurrency };
  } catch (err) {
    // Anything that escapes still lands in the database, once.
    if (!(err instanceof AppError)) {
      await recordFailure({
        orgId: params.orgId,
        userId: params.userId,
        shopDomain: params.shopDomain,
        grant: "authorization_code",
        code: "install_error",
        detail: (err as Error)?.message ?? "Unknown failure while saving the connection",
        storeId,
        requestId: params.requestId,
      });
    }
    throw err;
  }
}
