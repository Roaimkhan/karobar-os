import "server-only";

import { AppError } from "@/lib/errors";
import { resolveAccessToken } from "./credentials";
import { createLiveShopifyClient } from "./live";
import type { ShopifyClient } from "./types";

export * from "./types";

/**
 * THE ONLY way to obtain a Shopify client. There is one implementation: the live
 * Admin GraphQL adapter. There is no in-memory substitute, no `SHOPIFY_MODE`
 * switch, and no code path that can report a successful write to a store that
 * does not exist.
 *
 * That switch used to exist. It let a store row say "connected" while writes
 * went to a fake adapter, which is precisely the class of lie this project must
 * never tell a merchant. Removed deliberately, not merely disabled.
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
  // Token resolution happens here and nowhere else: encrypted at rest, refreshed
  // single-flight if expiring, never returned to a caller.
  let token: string;
  try {
    ({ token } = await resolveAccessToken(params.storeId));
  } catch (err) {
    if (err instanceof AppError) throw err;
    throw new AppError(
      "credential_unavailable",
      409,
      "This store has no usable Shopify credentials. Reconnect the store.",
    );
  }

  if (!token) {
    throw new AppError(
      "missing_credentials",
      409,
      "This store has no usable Shopify credentials. Reconnect the store.",
    );
  }

  return createLiveShopifyClient({ shopDomain: params.shopDomain, accessToken: token });
}
