import "server-only";

import { normalizeShopDomain } from "./hmac";

/**
 * Public-safe Shopify connection configuration for the *connecting* UI.
 *
 * Deliberately contains NO secrets: only whether OAuth is wired up, and which
 * store handle (if any) should be pre-filled to make the button one-click.
 *
 * SHOPIFY_DEFAULT_SHOP is a convenience for demos and single-store deployments.
 * It is NOT a tenancy decision — the shop a token is minted for always comes
 * from the OAuth state row, and the store is always bound to the authenticated
 * user's org. Pre-filling a handle only saves typing.
 */
export function shopifyDefaultShop(): string | null {
  const raw = (process.env.SHOPIFY_DEFAULT_SHOP ?? "").trim();
  if (!raw) return null;
  return normalizeShopDomain(raw);
}

export function shopifyConnectConfig(): { oauthReady: boolean; defaultShop: string | null } {
  const oauthReady = Boolean(
    process.env.SHOPIFY_API_KEY?.trim() && process.env.SHOPIFY_API_SECRET?.trim(),
  );
  return { oauthReady, defaultShop: oauthReady ? shopifyDefaultShop() : null };
}
