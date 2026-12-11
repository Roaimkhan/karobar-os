import "server-only";

import { randomBytes } from "node:crypto";
import { adminClient } from "@/lib/supabase/admin";
import { AppError } from "@/lib/errors";
import { storeCredential } from "./credentials";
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

/** Persist the connection, sealing tokens. Scoped to the org from OAuth state. */
export async function completeOAuthInstall(params: {
  orgId: string;
  userId: string;
  shopDomain: string;
  token: Awaited<ReturnType<typeof exchangeCodeForToken>>;
}): Promise<{ storeId: string }> {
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

  const { data: store, error } = await db
    .from("stores")
    .upsert(
      {
        org_id: params.orgId,
        platform: "shopify",
        shop_domain: params.shopDomain,
        connection_status: "connected",
        scopes: params.token.scopes,
        created_by: params.userId,
        last_error: null,
      },
      { onConflict: "org_id,shop_domain" },
    )
    .select("id")
    .single();

  if (error || !store) throw new AppError("store_save_failed", 500, "Could not save the store connection");

  await storeCredential({
    storeId: store.id,
    accessToken: params.token.accessToken,
    authMode: "oauth",
    scopes: params.token.scopes,
    accessTokenExpiresAt: params.token.accessTokenExpiresAt,
    refreshToken: params.token.refreshToken,
    refreshTokenExpiresAt: params.token.refreshTokenExpiresAt,
  });

  await db.from("audit_log").insert({
    org_id: params.orgId,
    actor_type: "user",
    actor_id: params.userId,
    action: "store.oauth_installed",
    entity_type: "store",
    entity_id: store.id,
    after: {
      shop_domain: params.shopDomain,
      scopes: params.token.scopes,
      expiring: Boolean(params.token.accessTokenExpiresAt),
    },
    metadata: {},
  });

  return { storeId: store.id };
}
