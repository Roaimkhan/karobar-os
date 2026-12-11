import "server-only";

import { AppError } from "@/lib/errors";
import { resolveAccessToken } from "./credentials";
import { createMockShopifyClient } from "./mock";
import { createLiveShopifyClient } from "./live";
import type { ShopifyClient } from "./types";

export * from "./types";

/**
 * THE ONLY way to obtain a Shopify client.
 *
 * Caller contract:
 *   1. orgId came from requireTenant() (never from the request body).
 *   2. storeId came from requireStore(tenant) (never from the request body).
 *
 * The returned client is bound to that single store. There is no "pass a shop
 * domain" entry point anywhere in the app.
 */
export async function getShopifyClient(params: {
  storeId: string;
  orgId: string;
  shopDomain: string;
}): Promise<ShopifyClient> {
  const mode = (process.env.SHOPIFY_MODE ?? "mock").toLowerCase();

  if (mode === "mock") {
    return createMockShopifyClient(params.shopDomain);
  }

  if (mode !== "live") {
    throw new AppError("shopify_mode_invalid", 500, `Unknown SHOPIFY_MODE: ${mode}`);
  }

  // Token resolution happens here and nowhere else: encrypted at rest, refreshed
  // single-flight if expiring, never returned to a caller.
  const { token } = await resolveAccessToken(params.storeId);
  return createLiveShopifyClient({ shopDomain: params.shopDomain, accessToken: token });
}
