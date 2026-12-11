import "server-only";

/**
 * Shopify Admin API surface we depend on — expressed as a narrow interface so
 * the rest of the app never touches HTTP, tokens, or GraphQL directly.
 *
 * ONE implementation: the live Admin GraphQL adapter. There is no in-memory
 * substitute — a write either reaches the merchant's real store or it fails
 * loudly. See `index.ts` for why the fake adapter was deleted.
 *
 * SECURITY: implementations receive an already-decrypted token from a
 * server-only credential resolver. The token must never appear in an error
 * message, log line, or thrown object.
 */

export type ShopifyMoney = { amount: string; currencyCode: string };

export type ShopifyVariantInput = {
  sku?: string | null;
  price?: string | null;
  options?: Record<string, string>;
  /** Stock the merchant stated; applied as a real inventory level after create. */
  inventory?: number | null;
  inventoryQuantity?: number | null;
};

export type ShopifyProductCreateInput = {
  title: string;
  descriptionHtml: string;
  tags: string[];
  vendor?: string | null;
  productType?: string | null;
  status: "DRAFT" | "ACTIVE";
  seo?: { title?: string | null; description?: string | null } | null;
  variants: ShopifyVariantInput[];
  /** Publicly reachable URLs (Supabase signed URLs) for generated media. */
  mediaUrls?: string[];
};

export type ShopifyProduct = {
  id: string; // gid://shopify/Product/123
  legacyResourceId: string;
  handle: string;
  title: string;
  status: "DRAFT" | "ACTIVE" | "ARCHIVED";
  adminUrl: string | null;
  variants: Array<{
    id: string;
    sku: string | null;
    price: string | null;
    inventoryQuantity: number | null;
    inventoryItem?: { id: string } | null;
  }>;
  media: Array<{ id: string; url: string | null; status: string }>;
};

export type ShopifyInventoryLevel = {
  inventoryItemId: string;
  sku: string | null;
  available: number;
  locationName: string | null;
};

export type ShopifyClient = {
  readonly shopDomain: string;

  /** Cheap connectivity + scope probe. Throws ShopifyError on failure. */
  getShop(): Promise<{ name: string; currencyCode: string; myshopifyDomain: string }>;

  productCreate(input: ShopifyProductCreateInput): Promise<ShopifyProduct>;
  productGet(id: string): Promise<ShopifyProduct | null>;
  productPublish(id: string): Promise<ShopifyProduct>;

  /** True when the product really carries the Online Store publication. */
  isPublishedToOnlineStore(id: string): Promise<boolean>;

  /** Resolves the store's "Online Store" sales channel by name. */
  onlineStorePublication(): Promise<{ id: string; name: string }>;

  /** Storefront URL and whether Shopify's password gate is still up. */
  storefrontStatus(): Promise<{ url: string; passwordProtected: boolean }>;

  /** Look up by an idempotency marker we set in a metafield/tag. */
  findProductByMarker(marker: string): Promise<ShopifyProduct | null>;

  getInventoryBySku(skus: string[]): Promise<ShopifyInventoryLevel[]>;
  setInventoryLevel(input: {
    inventoryItemId: string;
    available: number;
    reason: string;
  }): Promise<{ available: number }>;

  createPriceRule(input: {
    title: string;
    percentageOff: number;
    startsAt: string;
    endsAt?: string | null;
  }): Promise<{ id: string; title: string }>;
};

export class ShopifyError extends Error {
  readonly code: string;
  readonly retryable: boolean;
  readonly userMessage: string;

  constructor(code: string, userMessage: string, opts?: { retryable?: boolean }) {
    // Message is deliberately generic: upstream Shopify payloads can echo the
    // request (and therefore headers) back, so they are never passed through.
    super(`shopify:${code}`);
    this.name = "ShopifyError";
    this.code = code;
    this.retryable = opts?.retryable ?? false;
    this.userMessage = userMessage;
  }
}
