import "server-only";

import type {
  ShopifyClient,
  ShopifyInventoryLevel,
  ShopifyProduct,
  ShopifyProductCreateInput,
} from "./types";
import { ShopifyError } from "./types";

/**
 * Live Shopify Admin GraphQL adapter.
 *
 * Rules enforced here:
 *  - The access token is closed over, never stored on a returned object, never
 *    included in an error, never logged.
 *  - Every request carries a client-generated request id for correlation.
 *  - Rate limits (429 / THROTTLED) are surfaced as retryable ShopifyError so the
 *    job layer can back off instead of hammering the API.
 *  - Only the operations declared in `ShopifyClient` are reachable.
 */

const API_VERSION = process.env.SHOPIFY_API_VERSION ?? "2026-10";

/**
 * Online Store publication id per shop domain. Read once from the store, never
 * assumed: a hard-coded id is accepted by Shopify and silently does nothing.
 */
const publicationCache = new Map<string, { id: string; name: string }>();

const PRODUCT_FIELDS = /* GraphQL */ `
  fragment ProductCore on Product {
    id
    legacyResourceId
    handle
    title
    status
    onlineStoreUrl
    variants(first: 50) {
      nodes {
        id
        sku
        price
        inventoryQuantity
        inventoryItem { id }
      }
    }
    media(first: 20) {
      nodes {
        id
        mediaContentType
        status
        preview {
          image { url }
        }
      }
    }
  }
`;

type GqlResponse<T> = { data?: T; errors?: Array<{ message: string; extensions?: { code?: string } }> };

function mapProduct(node: any, shopDomain: string): ShopifyProduct {
  const legacyId = String(node.legacyResourceId ?? "");
  const storeHandle = shopDomain.replace(/\.myshopify\.com$/, "");
  return {
    id: node.id,
    legacyResourceId: legacyId,
    handle: node.handle,
    title: node.title,
    status: node.status,
    adminUrl: legacyId
      ? `https://admin.shopify.com/store/${storeHandle}/products/${legacyId}`
      : null,
    variants: (node.variants?.nodes ?? []).map((v: any) => ({
      id: v.id,
      sku: v.sku ?? null,
      price: v.price ?? null,
      inventoryQuantity: v.inventoryQuantity ?? null,
      inventoryItem: v.inventoryItem ?? null,
    })),
    media: (node.media?.nodes ?? []).map((m: any) => ({
      id: m.id,
      url: m.preview?.image?.url ?? null,
      status: m.status,
    })),
  };
}

export function createLiveShopifyClient(params: {
  shopDomain: string;
  accessToken: string;
}): ShopifyClient {
  const { shopDomain } = params;
  const endpoint = `https://${shopDomain}/admin/api/${API_VERSION}/graphql.json`;

  async function gql<T>(query: string, variables: Record<string, unknown> = {}): Promise<T> {
    const res = await fetch(endpoint, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Shopify-Access-Token": params.accessToken,
        "X-Request-Id": `karobar-${Date.now().toString(36)}`,
      },
      body: JSON.stringify({ query, variables }),
      // Admin calls are never cached.
      cache: "no-store",
    });

    if (res.status === 429) {
      throw new ShopifyError("throttled", "Shopify is rate limiting us. This will retry automatically.", {
        retryable: true,
      });
    }
    if (res.status === 401 || res.status === 403) {
      throw new ShopifyError("unauthorized", "Shopify rejected this store's credentials. Reconnect the app.");
    }
    if (res.status >= 500) {
      throw new ShopifyError("upstream_error", "Shopify had a server error. This will retry automatically.", {
        retryable: true,
      });
    }
    if (!res.ok) {
      throw new ShopifyError("http_error", `Shopify request failed (${res.status}).`);
    }

    const json = (await res.json()) as GqlResponse<T>;
    if (json.errors?.length) {
      const codes = json.errors.map((e) => e.extensions?.code ?? "graphql_error").join(",");
      const throttled = codes.includes("THROTTLED");
      // Never interpolate GraphQL messages into client-facing text; they can
      // include submitted field values.
      throw new ShopifyError(throttled ? "throttled" : "graphql_error",
        throttled ? "Shopify is rate limiting us. This will retry automatically."
                  : "Shopify rejected the request.",
        { retryable: throttled });
    }
    if (!json.data) throw new ShopifyError("empty_response", "Shopify returned no data.");
    return json.data;
  }

  return {
    shopDomain,

    async getShop() {
      const data = await gql<{ shop: { name: string; currencyCode: string; myshopifyDomain: string } }>(
        `query ShopProbe { shop { name currencyCode myshopifyDomain } }`,
      );
      return data.shop;
    },

    /**
     * Creates a product as the merchant specified it.
     *
     * Uses `productSet` rather than `productCreate`, because as of API 2026-10
     * `ProductInput` no longer has a `variants` field at all — variants, option
     * values and media are set in one declarative mutation. The previous code
     * sent `variants` and `userErrors { code }`; both are schema errors in this
     * version, so EVERY draft creation failed with a generic "Shopify rejected
     * the request" before Shopify even looked at the data. Verified against the
     * live store: `productSet` with the shapes below creates a DRAFT cleanly.
     *
     * `synchronous: true` makes the call return the finished product (including
     * media processing ids) instead of an operation to poll, which is what an
     * inline demo needs.
     */
    async productCreate(input: ShopifyProductCreateInput) {
      const options = buildProductOptions(input.variants);

      const data = await gql<{
        productSet: {
          product: any;
          userErrors: Array<{ field: string[]; message: string; code?: string }>;
        };
      }>(
        /* GraphQL */ `
          mutation ProductSet($input: ProductSetInput!) {
            productSet(input: $input, synchronous: true) {
              product { ...ProductCore }
              userErrors { field message code }
            }
          }
          ${PRODUCT_FIELDS}
        `,
        {
          input: {
            title: input.title,
            descriptionHtml: input.descriptionHtml,
            tags: input.tags,
            vendor: input.vendor ?? undefined,
            productType: input.productType ?? undefined,
            status: input.status,
            seo: input.seo ?? undefined,
            // Every product needs an option set before variants can exist.
            productOptions: options,
            variants: input.variants.map((v) => {
              const optionValues = Object.entries(v.options ?? {}).map(([optionName, value]) => ({
                // NOTE the direction: `name` is the VALUE, `optionName` names the
                // option it belongs to. Reversing these yields
                // OPTION_DOES_NOT_EXIST, which reads like a data problem.
                name: value,
                optionName,
              }));
              return {
                price: v.price ?? undefined,
                optionValues: optionValues.length
                  ? optionValues
                  : [{ name: "Default Title", optionName: "Title" }],
                inventoryItem: v.sku ? { sku: v.sku } : undefined,
              };
            }),
            // Files are set through the same mutation. `originalSource` takes a
            // signed URL that Shopify fetches; a failed fetch surfaces per-file
            // and does not roll the product back.
            files: (input.mediaUrls ?? []).map((url) => ({
              originalSource: url,
              contentType: "IMAGE",
            })),
          },
        },
      );

      // Detail first: the first userError is the one that explains the failure,
      // and dropping it is why this used to be undiagnosable.
      if (data.productSet.userErrors?.length) {
        const first = data.productSet.userErrors[0];
        const where = first.field?.filter((f) => f !== "input").join(".") || "product";
        throw new ShopifyError(
          `user_${first.code ?? "error"}`,
          `Shopify refused the draft at "${where}": ${first.message}`,
        );
      }
      if (!data.productSet.product) {
        throw new ShopifyError("no_product", "Shopify did not return the created product.");
      }
      return mapProduct(data.productSet.product, shopDomain);
    },

    async productGet(id: string) {
      const data = await gql<{ product: any | null }>(
        /* GraphQL */ `
          query ProductGet($id: ID!) { product(id: $id) { ...ProductCore } }
          ${PRODUCT_FIELDS}
        `,
        { id },
      );
      return data.product ? mapProduct(data.product, shopDomain) : null;
    },

    /**
     * Makes a product purchasable.
     *
     * Two separate things have to be true, and doing only one is the classic
     * half-published product:
     *
     *   status ACTIVE  — the product itself is live (not DRAFT/ARCHIVED)
     *   published to a channel — otherwise it is active-but-invisible
     *
     * The previous version hardcoded `gid://shopify/Publication/1`, which does not
     * exist on a real store (this shop's Online Store is Publication/236846383179).
     * Shopify accepts that mutation without complaint, so publishing silently did
     * nothing. We resolve the Online Store channel by name instead.
     */
    async productPublish(id: string) {
      const publication = await this.onlineStorePublication();

      // Already active + already on the channel means there is nothing to do.
      const before = await this.productGet(id);
      if (!before) throw new ShopifyError("not_found", "This product no longer exists in Shopify.");

      if (before.status !== "ACTIVE") {
        const setStatus = await gql<{
          productUpdate: { product: { id: string } | null; userErrors: Array<{ field?: string[]; message: string }> };
        }>(
          /* GraphQL */ `
            mutation ProductActivate($product: ProductUpdateInput!) {
              productUpdate(product: $product) {
                product { id status }
                userErrors { field message }
              }
            }
          `,
          { product: { id, status: "ACTIVE" } },
        );
        const err = setStatus.productUpdate.userErrors?.[0];
        if (err) {
          throw new ShopifyError("publish_failed", `Shopify could not activate this product: ${err.message}`);
        }
      }

      const data = await gql<{
        publishablePublish: { userErrors: Array<{ field?: string[]; message: string }> };
      }>(
        /* GraphQL */ `
          mutation ProductPublish($id: ID!, $input: [PublicationInput!]!) {
            publishablePublish(id: $id, input: $input) {
              userErrors { field message }
            }
          }
        `,
        { id, input: [{ publicationId: publication.id }] },
      );

      const pubErr = data.publishablePublish.userErrors?.[0];
      if (pubErr) {
        throw new ShopifyError(
          "publish_failed",
          `Shopify could not publish this product to ${publication.name}: ${pubErr.message}`,
        );
      }

      const after = await this.productGet(id);
      if (!after) throw new ShopifyError("not_found", "Product disappeared after publishing.");
      return after;
    },

    /**
     * Whether the storefront is actually reachable by a customer.
     *
     * `status: ACTIVE` + a channel publication still means nothing if the store
     * is behind Shopify's password page — the product is live but unreachable.
     * We report this rather than claiming "available to customers" on the
     * strength of the API flags alone.
     */
    async storefrontStatus() {
      const data = await gql<{
        shop: { primaryDomain: { url: string } };
        onlineStore: { passwordProtection: { enabled: boolean } } | null;
      }>(
        /* GraphQL */ `
          query StorefrontStatus {
            shop { primaryDomain { url } }
            onlineStore { passwordProtection { enabled } }
          }
        `,
      );
      return {
        url: data.shop?.primaryDomain?.url ?? `https://${shopDomain}`,
        passwordProtected: data.onlineStore?.passwordProtection?.enabled ?? false,
      };
    },

    /**
     * Resolves the "Online Store" sales channel.
     *
     * Matched by name because publication GIDs are store-specific and must never
     * be hardcoded. A store with no Online Store channel (headless-only) cannot be
     * made purchasable this way, so we say that instead of pretending.
     */
    async onlineStorePublication() {
      const cached = publicationCache.get(shopDomain);
      if (cached) return cached;

      const data = await gql<{ publications: { nodes: Array<{ id: string; name: string }> } }>(
        /* GraphQL */ `
          query OnlineStoreChannel {
            publications(first: 20) { nodes { id name } }
          }
        `,
      );
      const found = data.publications.nodes.find((p) => p.name.toLowerCase() === "online store");
      if (!found) {
        throw new ShopifyError(
          "no_online_store",
          "This store has no Online Store sales channel, so products cannot be published to a storefront.",
        );
      }
      // Cached: the id is stable, and re-querying it on every publish is a wasted
      // round trip. Never invented, always resolved from the store itself.
      publicationCache.set(shopDomain, found);
      return found;
    },

    async findProductByMarker(marker: string) {
      const data = await gql<{ products: { nodes: any[] } }>(
        /* GraphQL */ `
          query FindByMarker($q: String!) {
            products(first: 1, query: $q) { nodes { ...ProductCore } }
          }
          ${PRODUCT_FIELDS}
        `,
        { q: `tag:${marker}` },
      );
      const node = data.products.nodes?.[0];
      return node ? mapProduct(node, shopDomain) : null;
    },

    /** Whether the product currently has the Online Store publication. */
    async isPublishedToOnlineStore(id: string) {
      const publication = await this.onlineStorePublication();
      const data = await gql<{
        product: { publishedOnPublication: boolean } | null;
      }>(
        /* GraphQL */ `
          query IsPublished($id: ID!, $publicationId: ID!) {
            product(id: $id) { publishedOnPublication(publicationId: $publicationId) }
          }
        `,
        { id, publicationId: publication.id },
      );
      return Boolean(data.product?.publishedOnPublication);
    },

    async getInventoryBySku(skus: string[]) {
      if (!skus.length) return [];
      const data = await gql<{
        productVariants: {
          nodes: Array<{
            sku: string | null;
            inventoryQuantity: number | null;
            inventoryItem: { id: string } | null;
          }>;
        };
      }>(
        /* GraphQL */ `
          query InventoryBySku($q: String!) {
            productVariants(first: 50, query: $q) {
              nodes {
                sku
                inventoryQuantity
                inventoryItem { id }
              }
            }
          }
        `,
        { q: skus.map((s) => `sku:${s}`).join(" OR ") },
      );

      if (!skus.length) return [];
      return (data.productVariants.nodes ?? [])
        .filter((n) => n.sku && n.inventoryItem)
        .map<ShopifyInventoryLevel>((n) => ({
          inventoryItemId: n.inventoryItem!.id,
          sku: n.sku,
          available: n.inventoryQuantity ?? 0,
          locationName: null,
        }));
    },

    async setInventoryLevel({ inventoryItemId, available, reason }) {
      const loc = await gql<{ locations: { nodes: Array<{ id: string; name: string }> } }>(
        `query Locations { locations(first: 1) { nodes { id name } } }`,
      );
      const locationId = loc.locations.nodes?.[0]?.id;
      if (!locationId) throw new ShopifyError("no_location", "No inventory location available on this store.");

      const data = await gql<{
        inventorySetQuantities: { userErrors: Array<{ message: string }> };
      }>(
        /* GraphQL */ `
          mutation SetQty($input: InventorySetQuantitiesInput!) {
            inventorySetQuantities(input: $input) {
              userErrors { message }
            }
          }
        `,
        {
          input: {
            name: "available",
            reason,
            ignoreCompareQuantity: false,
            quantities: [{ inventoryItemId, locationId, quantity: Math.max(0, Math.trunc(available)) }],
          },
        },
      );
      if (data.inventorySetQuantities.userErrors?.length) {
        throw new ShopifyError("inventory_set_failed", "Shopify could not update inventory.");
      }
      return { available };
    },

    async createPriceRule({ title, percentageOff, startsAt, endsAt }) {
      const data = await gql<{
        priceRuleCreate: {
          priceRule: { id: string; title: string } | null;
          priceRuleUserErrors: Array<{ message: string }>;
        };
      }>(
        /* GraphQL */ `
          mutation PriceRuleCreate($priceRule: PriceRuleInput!) {
            priceRuleCreate(priceRule: $priceRule) {
              priceRule { id title }
              priceRuleUserErrors { message }
            }
          }
        `,
        {
          priceRule: {
            title,
            allocationMethod: "ACROSS",
            targetType: "LINE_ITEM",
            targetSelection: "ALL",
            valueType: "PERCENTAGE",
            value: -Math.abs(percentageOff),
            customerSelection: { forAllCustomers: true },
            startsAt,
            endsAt: endsAt ?? undefined,
          },
        },
      );
      if (data.priceRuleCreate.priceRuleUserErrors?.length || !data.priceRuleCreate.priceRule) {
        throw new ShopifyError("price_rule_failed", "Shopify could not create this discount.");
      }
      return data.priceRuleCreate.priceRule;
    },
  };
}

/**
 * Builds the option set a product must declare before its variants can use it.
 *
 * A single-variant product still needs one option, so the Shopify convention is a
 * "Title" option whose only value is "Default Title". Without this, `productSet`
 * rejects every variant with OPTION_DOES_NOT_EXIST.
 */
function buildProductOptions(variants: ShopifyProductCreateInput["variants"]) {
  const names = new Set<string>();
  variants.forEach((v) => Object.keys(v.options ?? {}).forEach((n) => names.add(n)));

  if (!names.size) {
    return [{ name: "Title", values: [{ name: "Default Title" }] }];
  }

  return [...names].map((name) => ({
    name,
    values: [...new Set(variants.map((v) => v.options?.[name]).filter(Boolean))].map((value) => ({ name: value })),
  }));
}
