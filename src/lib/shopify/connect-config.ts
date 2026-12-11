import "server-only";

import { normalizeShopDomain } from "./hmac";

/**
 * Public-safe Shopify connection configuration for the *connecting* UI.
 *
 * Deliberately contains NO secrets: only whether OAuth is wired up, and which
 * store handle (if any) should be pre-filled to make the button one-click.
 *
 * There is exactly ONE connection path: the authorization-code grant behind the
 * popup. There is no mock mode, no token-paste form, and no fallback adapter
 * selected by an environment variable — all of those were removed, because every
 * one of them could produce a store row that looked connected while no real
 * Shopify credential existed behind it.
 *
 * `SHOPIFY_GRANT` is still read, but only to explain a misconfiguration: a
 * deployment that says `client_credentials` is running with a store-org app, and
 * the popup cannot work there. Saying so is better than silently doing nothing.
 */

export function shopifyDefaultShop(): string | null {
  const raw = (process.env.SHOPIFY_DEFAULT_SHOP ?? "").trim();
  if (!raw) return null;
  return normalizeShopDomain(raw);
}

/** True when this deployment is (wrongly, for the popup path) set up for a store-org app. */
export function misconfiguredClientCredentialsGrant(): boolean {
  const grant = (process.env.SHOPIFY_GRANT ?? "").trim().toLowerCase();
  return grant === "client_credentials" || grant === "direct";
}

export function shopifyConnectConfig(): {
  oauthReady: boolean;
  defaultShop: string | null;
  /** Human-readable explanation when the deployment cannot connect, else null. */
  blockedReason: string | null;
} {
  const hasKey = Boolean(process.env.SHOPIFY_API_KEY?.trim());
  const hasSecret = Boolean(process.env.SHOPIFY_API_SECRET?.trim());

  if (!hasKey || !hasSecret) {
    return {
      oauthReady: false,
      defaultShop: shopifyDefaultShop(),
      blockedReason:
        "SHOPIFY_API_KEY and SHOPIFY_API_SECRET are not set on this deployment, so Shopify cannot be connected.",
    };
  }

  if (misconfiguredClientCredentialsGrant()) {
    return {
      oauthReady: false,
      defaultShop: shopifyDefaultShop(),
      blockedReason:
        "SHOPIFY_GRANT=client_credentials is set. That grant only works for an app inside the store's own organization and cannot open the approval window. Remove SHOPIFY_GRANT to use the one-click connection.",
    };
  }

  return { oauthReady: true, defaultShop: shopifyDefaultShop(), blockedReason: null };
}
