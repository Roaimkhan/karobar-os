import "server-only";

import { adminClient } from "@/lib/supabase/admin";
import { openSecret, sealSecret } from "@/lib/crypto";
import { AppError } from "@/lib/errors";

/**
 * Shopify credential storage + single-flight token refresh.
 *
 * Two auth modes:
 *   oauth         — expiring offline token + refresh token (token exchange)
 *   custom_token  — long-lived Admin API token pasted by the merchant
 *
 * Security invariants:
 *   - Tokens are sealed with AES-256-GCM (crypto.ts) and stored in base64 text
 *     columns. Only this module ever decrypts them.
 *   - The key is read at call time (`process.env`) so rotation needs no restart
 *     of the crypto module.
 *   - Refresh uses a DB-backed single-flight lock: concurrent callers do not
 *     stampede Shopify's token endpoint, and a rotated refresh token can never
 *     be used twice.
 */

export type AuthMode = "oauth" | "custom_token" | "client_credentials";

export type StoredCredential = {
  authMode: AuthMode;
  scopes: string[];
  accessTokenExpiresAt: string | null;
  refreshTokenExpiresAt: string | null;
};

function b64ToBuffer(v: string | null): Buffer {
  return Buffer.from(v ?? "", "base64");
}

// ---------------------------------------------------------------------------
// Read
// ---------------------------------------------------------------------------

type CredentialRow = {
  store_id: string;
  ct_b64: string;
  iv_b64: string;
  tag_b64: string;
  refresh_ct_b64: string | null;
  refresh_iv_b64: string | null;
  refresh_tag_b64: string | null;
  key_version: number;
  auth_mode: AuthMode;
  scopes: string[];
  access_token_expires_at: string | null;
  refresh_token_expires_at: string | null;
  refresh_error: string | null;
};

async function readCredentialRow(storeId: string): Promise<CredentialRow | null> {
  const db = adminClient();
  const { data, error } = await db
    .from("store_credentials")
    .select(
      "store_id, ct_b64, iv_b64, tag_b64, refresh_ct_b64, refresh_iv_b64, refresh_tag_b64, key_version, auth_mode, scopes, access_token_expires_at, refresh_token_expires_at, refresh_error",
    )
    .eq("store_id", storeId)
    .maybeSingle();

  if (error) throw new AppError("credential_lookup_failed", 500, "Could not load store credentials");
  return (data as CredentialRow | null) ?? null;
}

function decryptAccessToken(row: CredentialRow): string {
  try {
    return openSecret({
      ciphertext: b64ToBuffer(row.ct_b64),
      iv: b64ToBuffer(row.iv_b64),
      authTag: b64ToBuffer(row.tag_b64),
      keyVersion: row.key_version,
    });
  } catch {
    throw new AppError("credential_decrypt_failed", 500, "Stored Shopify credentials could not be read");
  }
}

/**
 * Resolve a usable access token for a store that the caller already resolved
 * from the tenant. Refreshes transparently when an OAuth token is near expiry.
 */
/**
 * Merchant-organization Dev Dashboard apps.
 *
 * When the app lives in the store's own organization, Shopify's grant is the
 * *client credentials* grant, not authorization code: there is no authorize URL,
 * no install link, no callback, and no refresh token. You POST the app's client
 * id + secret to the shop and get a token valid for ~24h (`expires_in`), which you
 * must re-mint before it lapses.
 *
 * The refresh-with-single-flight path below assumes a refresh token and would
 * dead-end with "This store's connection cannot be renewed" for these apps, so the
 * two grants are kept explicitly separate rather than special-cased inside it.
 */
export async function mintClientCredentialsToken(shopDomain: string): Promise<{
  accessToken: string;
  accessTokenExpiresAt: string | null;
  scopes: string[];
}> {
  const clientId = process.env.SHOPIFY_API_KEY;
  const clientSecret = process.env.SHOPIFY_API_SECRET;
  if (!clientId || !clientSecret) {
    throw new AppError("shopify_oauth_not_configured", 503, "Shopify credentials are not configured on this server");
  }

  const res = await fetch(`https://${shopDomain}/admin/oauth/access_token`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
    body: new URLSearchParams({
      grant_type: "client_credentials",
      client_id: clientId,
      client_secret: clientSecret,
    }),
    cache: "no-store",
  });

  if (!res.ok) {
    throw new AppError(
      "client_credentials_failed",
      400,
      "Shopify refused the client credentials grant. The app and store must be in the same organization.",
    );
  }

  const payload = (await res.json()) as {
    access_token: string;
    scope?: string;
    expires_in?: number;
  };

  // Read expires_in rather than assuming 24h, then refresh with margin.
  const lifetime = payload.expires_in ?? 86_400;
  return {
    accessToken: payload.access_token,
    accessTokenExpiresAt: new Date(Date.now() + lifetime * 1000).toISOString(),
    scopes: (payload.scope ?? "").split(",").map((x) => x.trim()).filter(Boolean),
  };
}

export async function resolveAccessToken(storeId: string): Promise<{ token: string; authMode: AuthMode }> {
  const row = await readCredentialRow(storeId);
  if (!row) throw new AppError("missing_credentials", 409, "No Shopify credentials on file for this store");

  if (row.auth_mode === "custom_token") {
    return { token: decryptAccessToken(row), authMode: "custom_token" };
  }

  const expiresAt = row.access_token_expires_at ? new Date(row.access_token_expires_at).getTime() : 0;

  // Client-credentials stores have no refresh token by design — re-mint instead of
  // entering the refresh path, which would fail with a misleading error.
  if (row.auth_mode === "client_credentials") {
    if (expiresAt - Date.now() > 5 * 60 * 1000) {
      return { token: decryptAccessToken(row), authMode: "client_credentials" };
    }
    const store = await adminClient()
      .from("stores")
      .select("shop_domain")
      .eq("id", storeId)
      .maybeSingle();
    if (!store.data) throw new AppError("store_not_found", 404, "Store not found");

    const minted = await mintClientCredentialsToken(store.data.shop_domain);
    await storeCredential({
      storeId,
      accessToken: minted.accessToken,
      authMode: "client_credentials",
      scopes: minted.scopes,
      accessTokenExpiresAt: minted.accessTokenExpiresAt,
    });
    return { token: minted.accessToken, authMode: "client_credentials" };
  }

  // Refresh 5 minutes early to avoid racing the expiry mid-request.
  const needsRefresh = !expiresAt || expiresAt - Date.now() < 5 * 60 * 1000;

  if (!needsRefresh) {
    return { token: decryptAccessToken(row), authMode: "oauth" };
  }

  const refreshed = await refreshWithSingleFlight(storeId);
  return { token: refreshed, authMode: "oauth" };
}

// ---------------------------------------------------------------------------
// Write
// ---------------------------------------------------------------------------

export async function storeCredential(params: {
  storeId: string;
  accessToken: string;
  authMode: AuthMode;
  scopes: string[];
  accessTokenExpiresAt?: string | null;
  refreshToken?: string | null;
  refreshTokenExpiresAt?: string | null;
}) {
  const db = adminClient();
  const access = sealSecret(params.accessToken);
  const refresh = params.refreshToken ? sealSecret(params.refreshToken) : null;

  const { error } = await db.from("store_credentials").upsert(
    {
      store_id: params.storeId,
      ct_b64: access.ciphertext.toString("base64"),
      iv_b64: access.iv.toString("base64"),
      tag_b64: access.authTag.toString("base64"),
      refresh_ct_b64: refresh ? refresh.ciphertext.toString("base64") : null,
      refresh_iv_b64: refresh ? refresh.iv.toString("base64") : null,
      refresh_tag_b64: refresh ? refresh.authTag.toString("base64") : null,
      key_version: access.keyVersion,
      auth_mode: params.authMode,
      scopes: params.scopes,
      access_token_expires_at: params.accessTokenExpiresAt ?? null,
      refresh_token_expires_at: params.refreshTokenExpiresAt ?? null,
      refresh_error: null,
      rotated_at: new Date().toISOString(),
    },
    { onConflict: "store_id" },
  );

  if (error) {
    // Carry the database's own reason into the message. It is a column/constraint
    // complaint, never token material, and without it a failed write is invisible.
    throw new AppError(
      "credential_store_failed",
      500,
      `Could not save Shopify credentials: ${error.message ?? "unknown database error"}`,
    );
  }
}

export async function getCredentialSummary(storeId: string): Promise<StoredCredential | null> {
  const row = await readCredentialRow(storeId);
  if (!row) return null;
  return {
    authMode: row.auth_mode,
    scopes: row.scopes,
    accessTokenExpiresAt: row.access_token_expires_at,
    refreshTokenExpiresAt: row.refresh_token_expires_at,
  };
}

// ---------------------------------------------------------------------------
// Single-flight refresh
// ---------------------------------------------------------------------------

const LOCK_MS = 30_000;

/**
 * Refreshes an expiring OAuth access token exactly once across concurrent
 * callers.
 *
 * The lock is a conditional UPDATE on the credential row. Whoever wins performs
 * the refresh; everyone else re-reads the row and uses the fresh token. Because
 * Shopify rotates refresh tokens on use, executing this twice concurrently would
 * invalidate the store connection — the lock is a correctness requirement, not
 * an optimisation.
 */
async function refreshWithSingleFlight(storeId: string): Promise<string> {
  const db = adminClient();
  const workerId = `refresh-${crypto.randomUUID()}`;
  const lockUntil = new Date(Date.now() + LOCK_MS).toISOString();

  const { data: won } = await db
    .from("store_credentials")
    .update({ refresh_locked_until: lockUntil })
    .eq("store_id", storeId)
    .or(`refresh_locked_until.is.null,refresh_locked_until.lt.${new Date().toISOString()}`)
    .select("store_id")
    .maybeSingle();

  if (!won) {
    // Someone else is refreshing: wait briefly, then use their result.
    for (let i = 0; i < 12; i++) {
      await new Promise((r) => setTimeout(r, 750));
      const row = await readCredentialRow(storeId);
      if (!row) throw new AppError("missing_credentials", 409, "No Shopify credentials on file");
      const exp = row.access_token_expires_at ? new Date(row.access_token_expires_at).getTime() : 0;
      if (exp - Date.now() > 30_000) return decryptAccessToken(row);
    }
    throw new AppError("token_refresh_in_progress", 503, "Shopify connection is refreshing. Try again shortly.");
  }

  try {
    const row = await readCredentialRow(storeId);
    if (!row?.refresh_ct_b64) {
      throw new AppError("refresh_unavailable", 409, "This store's connection cannot be renewed. Reconnect Shopify.");
    }

    // Re-check: another worker may have refreshed between our read and lock.
    const exp = row.access_token_expires_at ? new Date(row.access_token_expires_at).getTime() : 0;
    if (exp - Date.now() > 60_000) return decryptAccessToken(row);

    const refreshToken = openSecret({
      ciphertext: b64ToBuffer(row.refresh_ct_b64),
      iv: b64ToBuffer(row.refresh_iv_b64),
      authTag: b64ToBuffer(row.refresh_tag_b64),
      keyVersion: row.key_version,
    });

    const { data: store } = await db
      .from("stores")
      .select("shop_domain")
      .eq("id", storeId)
      .maybeSingle();
    if (!store) throw new AppError("store_not_found", 404, "Store not found");

    const clientId = process.env.SHOPIFY_API_KEY;
    const clientSecret = process.env.SHOPIFY_API_SECRET;
    if (!clientId || !clientSecret) {
      throw new AppError("shopify_oauth_not_configured", 503, "Shopify OAuth is not configured on this server");
    }

    const res = await fetch(`https://${store.shop_domain}/admin/oauth/access_token`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
      body: new URLSearchParams({
        client_id: clientId,
        client_secret: clientSecret,
        grant_type: "refresh_token",
        refresh_token: refreshToken,
      }),
      cache: "no-store",
    });

    if (!res.ok) {
      await db
        .from("store_credentials")
        .update({ refresh_error: `refresh_failed_${res.status}`, refresh_locked_until: null })
        .eq("store_id", storeId);
      await db
        .from("stores")
        .update({ connection_status: "invalid_token", last_error: "token_refresh_failed" })
        .eq("id", storeId);

      throw new AppError("token_refresh_failed", 409, "Shopify rejected the connection refresh. Please reconnect the store.");
    }

    const payload = (await res.json()) as {
      access_token: string;
      expires_in?: number;
      refresh_token?: string;
      refresh_token_expires_in?: number;
      scope?: string;
    };

    const now = Date.now();
    await storeCredential({
      storeId,
      accessToken: payload.access_token,
      authMode: "oauth",
      scopes: (payload.scope ?? row.scopes.join(",")).split(",").map((s) => s.trim()).filter(Boolean),
      accessTokenExpiresAt: payload.expires_in ? new Date(now + payload.expires_in * 1000).toISOString() : null,
      // Shopify rotates the refresh token; persist the new one atomically.
      refreshToken: payload.refresh_token ?? refreshToken,
      refreshTokenExpiresAt: payload.refresh_token_expires_in
        ? new Date(now + payload.refresh_token_expires_in * 1000).toISOString()
        : row.refresh_token_expires_at,
    });

    const { data: owner } = await db.from("stores").select("org_id").eq("id", storeId).maybeSingle();
    if (!owner?.org_id) throw new AppError("store_not_found", 404, "Store not found");

    await db.from("audit_log").insert({
      org_id: owner.org_id,
      actor_type: "system",
      actor_id: null,
      action: "shopify.token_refreshed",
      entity_type: "store",
      entity_id: storeId,
      metadata: { worker: workerId.slice(0, 12) },
    });

    return payload.access_token;
  } finally {
    await db.from("store_credentials").update({ refresh_locked_until: null }).eq("store_id", storeId);
  }
}
