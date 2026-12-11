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

export type ConnectMode = "popup" | "direct" | "none";

/**
 * How this deployment connects a store.
 *
 *  - `popup`  — a Partner-org app with authorization code grant: the one-click
 *               window flow. The product path for many merchants.
 *  - `direct` — the app lives in the store's own organization, so there is no
 *               authorize URL to open. Shopify issues a ~24h token via the client
 *               credentials grant instead. Both grants use the same client id +
 *               secret, which is why this has to be chosen explicitly rather than
 *               inferred.
 *  - `none`   — no credentials configured on the deployment.
 */
export function shopifyConnectConfig(): {
  mode: ConnectMode;
  oauthReady: boolean;
  defaultShop: string | null;
} {
  const configured = Boolean(
    process.env.SHOPIFY_API_KEY?.trim() && process.env.SHOPIFY_API_SECRET?.trim(),
  );
  if (!configured) return { mode: "none", oauthReady: false, defaultShop: null };

  const explicit = (process.env.SHOPIFY_GRANT ?? "").trim().toLowerCase();
  let mode: ConnectMode;
  if (explicit === "client_credentials" || explicit === "direct") mode = "direct";
  else if (explicit === "authorization_code" || explicit === "popup") mode = "popup";
  // Default deliberately stays the popup: it is the only path that can serve more
  // than one merchant, and silently downgrading a product deployment would be worse
  // than requiring one explicit env var for a single-store demo.
  else mode = "popup";

  return { mode, oauthReady: true, defaultShop: shopifyDefaultShop() };
}
