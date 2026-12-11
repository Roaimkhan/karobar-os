import "server-only";

import { randomUUID } from "node:crypto";
import type {
  ShopifyClient,
  ShopifyInventoryLevel,
  ShopifyProduct,
  ShopifyProductCreateInput,
} from "./types";
import { ShopifyError } from "./types";

/**
 * In-memory Shopify adapter for demos, CI, and the first end-to-end path.
 *
 * Behaviour is intentionally *Shopify-shaped*, not convenient: products start
 * as DRAFT, ids look like gids, and duplicate detection works the way the real
 * API's behaviour is emulated by the idempotency wrapper.
 *
 * State lives in a module-level Map, so it resets on restart — fine for a demo,
 * explicitly not durable. Promoted to a file-backed store only if needed.
 */

type MockStore = {
  name: string;
  currencyCode: string;
  myshopifyDomain: string;
};

const DEFAULT_SHOP: MockStore = {
  name: "Karobar Demo Store",
  currencyCode: "PKR",
  myshopifyDomain: "karobar-demo.myshopify.com",
};

const stores = new Map<string, MockStore>();
const products = new Map<string, ShopifyProduct[]>();
const inventory = new Map<string, Map<string, ShopifyInventoryLevel>>();
const priceRules = new Map<string, Map<string, { id: string; title: string }>>();

function bucket<T>(map: Map<string, T>, key: string, init: () => T): T {
  let v = map.get(key);
  if (!v) {
    v = init();
    map.set(key, v);
  }
  return v;
}

let counter = 1000;
const nextLegacyId = () => String(++counter);

/** Network latency simulation, so the UI exercises real async states. */
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export function createMockShopifyClient(shopDomain: string): ShopifyClient {
  const store = bucket(stores, shopDomain, () => ({ ...DEFAULT_SHOP, myshopifyDomain: shopDomain }));
  const productList = bucket(products, shopDomain, () => [] as ShopifyProduct[]);

  return {
    shopDomain,

    async getShop() {
      await sleep(60);
      return { name: store.name, currencyCode: store.currencyCode, myshopifyDomain: store.myshopifyDomain };
    },

    async productCreate(input: ShopifyProductCreateInput) {
      await sleep(220);
      if (!input.title?.trim()) throw new ShopifyError("invalid_title", "Product title is required.");

      const legacyId = nextLegacyId();
      const handle = input.title
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-|-$/g, "")
        .slice(0, 60);

      const product: ShopifyProduct = {
        id: `gid://shopify/Product/${legacyId}`,
        legacyResourceId: legacyId,
        handle,
        title: input.title,
        status: input.status,
        adminUrl: `https://admin.shopify.com/store/${shopDomain.replace(".myshopify.com", "")}/products/${legacyId}`,
        variants: input.variants.map((v, i) => ({
          id: `gid://shopify/ProductVariant/${legacyId}${i + 1}`,
          sku: v.sku ?? null,
          price: v.price ?? null,
          inventoryQuantity: v.inventoryQuantity ?? null,
        })),
        media: (input.mediaUrls ?? []).map((url, i) => ({
          id: `gid://shopify/MediaImage/${legacyId}m${i + 1}`,
          url,
          status: "READY",
        })),
      };

      productList.unshift(product);

      const inv = bucket(inventory, shopDomain, () => new Map<string, ShopifyInventoryLevel>());
      input.variants.forEach((v, i) => {
        if (!v.sku) return;
        inv.set(v.sku, {
          inventoryItemId: `gid://shopify/InventoryItem/${legacyId}${i + 1}`,
          sku: v.sku,
          available: v.inventoryQuantity ?? 0,
          locationName: "Karachi Studio",
        });
      });

      return product;
    },

    async productGet(id: string) {
      await sleep(40);
      return productList.find((p) => p.id === id) ?? null;
    },

    async productPublish(id: string) {
      await sleep(160);
      const p = productList.find((x) => x.id === id);
      if (!p) throw new ShopifyError("not_found", "That product no longer exists in Shopify.");
      p.status = "ACTIVE";
      return p;
    },

    async findProductByMarker(marker: string) {
      await sleep(40);
      return productList.find((p) => p.handle.endsWith(marker)) ?? null;
    },

    async getInventoryBySku(skus: string[]) {
      await sleep(50);
      const inv = bucket(inventory, shopDomain, () => new Map<string, ShopifyInventoryLevel>());
      return skus
        .map((sku) => inv.get(sku))
        .filter((v): v is ShopifyInventoryLevel => Boolean(v));
    },

    async setInventoryLevel({ inventoryItemId, available }) {
      await sleep(120);
      const inv = bucket(inventory, shopDomain, () => new Map<string, ShopifyInventoryLevel>());
      for (const level of inv.values()) {
        if (level.inventoryItemId === inventoryItemId) {
          level.available = available;
          return { available };
        }
      }
      throw new ShopifyError("not_found", "Inventory item not found.");
    },

    async createPriceRule({ title, percentageOff }) {
      await sleep(140);
      const rules = bucket(priceRules, shopDomain, () => new Map());
      const id = `gid://shopify/PriceRule/${nextLegacyId()}`;
      const rule = { id, title: `${title} (${percentageOff}% off)` };
      rules.set(id, rule);
      return rule;
    },
  };
}

/** Test/demo helper: wipe all mock state. */
export function resetMockShopify() {
  products.clear();
  inventory.clear();
  priceRules.clear();
}

export function mockProductId(): string {
  return `gid://shopify/Product/${randomUUID().slice(0, 8)}`;
}
