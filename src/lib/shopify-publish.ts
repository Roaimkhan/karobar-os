import "server-only";

import { adminClient } from "@/lib/supabase/admin";
import { AppError } from "@/lib/errors";
import { getShopifyClient } from "@/lib/shopify";
import { ShopifyError } from "@/lib/shopify/types";

/**
 * Executes `publish_shopify_product` jobs: takes a product that already exists in
 * Shopify as a DRAFT and makes it purchasable.
 *
 * Publishing is deliberately a SEPARATE, EXPLICIT act from approval. Approval
 * answers "is this copy and these images right?"; publishing answers "should this
 * be on sale?" — and it is the one step a merchant cannot undo by re-reading a
 * page, because customers can see and buy it. It therefore gets:
 *
 *   - its own endpoint and its own confirmation flag
 *   - its own job type with a dedupe key, so a double-click cannot double-write
 *   - the store resolved from the tenant, never from the request body
 *
 * Idempotency: the job dedupe key is (product, approved revision), so re-pressing
 * Publish re-reads the recorded outcome instead of hitting Shopify again. The
 * operation itself is naturally idempotent — republishing an already-published
 * product is a no-op on Shopify's side.
 */

export function publishJobDedupeKey(params: { productId: string; revisionId: string | null }): string {
  return `publish_shopify_product:v1:${params.productId}:${params.revisionId ?? "none"}`;
}

/**
 * Reads the storefront's current reachability without performing a write.
 * Used to keep the UI truthful on repeat presses and after a reused job.
 */
/** Admin deep link for the store's password setting, derived from its domain. */
function shopPreferencesUrl(storefrontUrl: string): string {
  const handle = storefrontUrl.replace(/^https?:\/\//, "").replace(/\.myshopify\.com.*$/, "");
  return `https://admin.shopify.com/store/${handle}/online_store/preferences`;
}

async function currentStorefront(params: { orgId: string; storeId: string; productId: string }) {
  const { orgId, storeId, productId } = params;
  const { data: store } = await adminClient()
    .from("stores")
    .select("shop_domain")
    .eq("id", storeId)
    .eq("org_id", orgId)
    .maybeSingle();
  if (!store?.shop_domain) return null;

  const client = await getShopifyClient({ orgId, storeId, shopDomain: store.shop_domain });
  const storefront = await client.storefrontStatus();

  // The product handle is needed to build a direct link; fall back to the shop
  // root when the product itself cannot be read.
  const { data: product } = await adminClient()
    .from("products")
    .select("shopify_handle")
    .eq("id", productId)
    .eq("org_id", orgId)
    .maybeSingle();

  return {
    url: storefront.url,
    passwordProtected: storefront.passwordProtected,
    productUrl: product?.shopify_handle ? `${storefront.url}/products/${product.shopify_handle}` : null,
  };
}

export async function enqueuePublishJob(params: {
  orgId: string;
  storeId: string;
  productId: string;
  shopifyProductId: string;
  revisionId: string | null;
  createdBy: string;
}): Promise<string> {
  const db = adminClient();
  const { data, error } = await db.rpc("enqueue_job", {
    p_org_id: params.orgId,
    p_store_id: params.storeId,
    p_product_id: params.productId,
    p_job_type: "publish_shopify_product",
    p_dedupe_key: publishJobDedupeKey({ productId: params.productId, revisionId: params.revisionId }),
    p_payload: {
      productId: params.productId,
      shopifyProductId: params.shopifyProductId,
      revisionId: params.revisionId,
    },
    p_created_by: params.createdBy,
  });

  if (error || !data) throw new AppError("job_enqueue_failed", 500, "Could not queue the publish step.");
  return data as string;
}

export type PublishOutcome = {
  shopifyProductId: string;
  adminUrl: string | null;
  /** Direct product URL on the storefront. */
  onlineStoreUrl: string | null;
  status: string;
  /** True when Shopify's storefront password gate is still up. */
  storefrontLocked: boolean;
  /** Deep link to the Shopify screen that controls the password gate. */
  unlockUrl: string | null;
  reused: boolean;
};

/**
 * Worker entry point. Safe to call repeatedly for the same job.
 */
export async function executePublishProductJob(params: { jobId: string }): Promise<PublishOutcome> {
  const db = adminClient();

  const { data: job, error: jobErr } = await db.from("jobs").select("*").eq("id", params.jobId).maybeSingle();
  if (jobErr) throw new AppError("job_lookup_failed", 500, "Could not load the job");
  if (!job) throw new AppError("job_not_found", 404, "Job not found");

  if (job.status === "succeeded") {
    const result = (job.result ?? {}) as Partial<PublishOutcome>;

    // A recorded success is the authoritative write outcome — but storefront
    // state (password gate, product URL) can change after the fact, and older
    // results may predate these fields entirely. Re-read them so a repeat press
    // never shows stale or missing information.
    const fresh =
      job.store_id && job.product_id
        ? await currentStorefront({
            orgId: job.org_id,
            storeId: job.store_id,
            productId: job.product_id,
          }).catch(() => null)
        : null;

    return {
      shopifyProductId: result.shopifyProductId ?? "",
      adminUrl: result.adminUrl ?? null,
      onlineStoreUrl: fresh?.productUrl ?? result.onlineStoreUrl ?? null,
      status: result.status ?? "ACTIVE",
      storefrontLocked: fresh?.passwordProtected ?? result.storefrontLocked ?? false,
      unlockUrl: result.unlockUrl ?? (fresh ? shopPreferencesUrl(fresh.url) : null),
      reused: true,
    };
  }

  const payload = (job.payload ?? {}) as {
    productId: string;
    shopifyProductId: string;
    revisionId: string | null;
  };

  // A job row may be created without a store binding, but nothing can be written
  // to Shopify without one — fail before touching the API.
  if (!job.store_id) {
    throw new AppError("store_not_found", 409, "This job has no connected store.");
  }
  const storeId = job.store_id;

  if (!payload.shopifyProductId) {
    throw new AppError("nothing_to_publish", 409, "This product has no Shopify draft to publish.");
  }

  await db.from("jobs").update({ status: "running" }).eq("id", job.id);

  try {
    const { data: store } = await db
      .from("stores")
      .select("id, org_id, shop_domain, connection_status")
      .eq("id", storeId)
      .eq("org_id", job.org_id)
      .maybeSingle();
    if (!store) throw new AppError("store_not_found", 404, "Store not found");
    if (store.connection_status !== "connected") {
      throw new AppError("store_disconnected", 409, "The Shopify connection needs to be renewed.");
    }

    const client = await getShopifyClient({
      orgId: job.org_id,
      storeId,
      shopDomain: store.shop_domain ?? "",
    });
    const published = await client.productPublish(payload.shopifyProductId);

    // Store the channel we published to, so the UI can name it honestly rather
    // than claiming "live" without saying where.
    const channel = await client.onlineStorePublication().catch(() => null);
    const storefront = await client.storefrontStatus().catch(() => null);

    // Shopify exposes password protection as READ-ONLY on the Admin API — there
    // is no mutation for it — so the most we can do is send the merchant to the
    // one screen that controls it.
    const shopHandle = store.shop_domain.replace(/\.myshopify\.com$/, "");
    const unlockUrl = `https://admin.shopify.com/store/${shopHandle}/online_store/preferences`;

    await db
      .from("products")
      .update({
        status: "published",
        published_at: new Date().toISOString(),
        shopify_handle: published.handle ?? null,
        shopify_admin_url: published.adminUrl ?? null,
      })
      .eq("id", payload.productId)
      .eq("org_id", job.org_id);

    await db.from("shopify_write_log").insert({
      org_id: job.org_id,
      store_id: storeId,
      product_id: payload.productId,
      operation: "productPublish",
      idempotency_key: publishJobDedupeKey({
        productId: payload.productId,
        revisionId: payload.revisionId,
      }),
      request_hash: payload.revisionId ?? "none",
      status: "succeeded",
      shopify_gid: published.id,
      response_summary: `Published to ${channel?.name ?? "Online Store"}`,
      requested_by: job.created_by,
    });

    await db.from("audit_log").insert({
      org_id: job.org_id,
      actor_type: "user",
      actor_id: job.created_by,
      action: "product.published",
      entity_type: "product",
      entity_id: payload.productId,
      metadata: {
        shopify_product_id: published.id,
        channel: channel?.name ?? "Online Store",
        store: store.shop_domain ?? null,
      },
    });

    const result: PublishOutcome = {
      shopifyProductId: published.id,
      adminUrl: published.adminUrl ?? null,
      onlineStoreUrl: storefront ? `${storefront.url}/products/${published.handle}` : null,
      status: published.status,
      storefrontLocked: storefront?.passwordProtected ?? false,
      unlockUrl,
      reused: false,
    };

    await db
      .from("jobs")
      .update({ status: "succeeded", finished_at: new Date().toISOString(), result })
      .eq("id", job.id);

    return result;
  } catch (err) {
    const code = err instanceof ShopifyError ? err.code : err instanceof AppError ? err.code : "unknown";
    const message = err instanceof Error ? err.message : "Publishing failed.";
    const terminal = !(err instanceof ShopifyError && err.retryable);

    // Persist the real reason. Vercel function logs expire and are not available
    // on this plan, so the database is the only place a failure can be explained
    // after the fact.
    await db.from("audit_log").insert({
      org_id: job.org_id,
      actor_type: "system",
      actor_id: null,
      action: "product.publish_failed",
      entity_type: "product",
      entity_id: payload.productId,
      metadata: { error_code: code, error_message: message.slice(0, 500) },
    });

    await db.from("shopify_write_log").insert({
      org_id: job.org_id,
      store_id: storeId,
      product_id: payload.productId,
      operation: "productPublish",
      idempotency_key: publishJobDedupeKey({
        productId: payload.productId,
        revisionId: payload.revisionId,
      }),
      request_hash: payload.revisionId ?? "none",
      status: "failed",
      error_code: code,
      error_message: message.slice(0, 500),
      requested_by: job.created_by,
    });

    await db
      .from("jobs")
      .update({
        status: terminal ? "failed" : "queued",
        finished_at: terminal ? new Date().toISOString() : null,
        attempts: (job.attempts ?? 0) + 1,
        last_error: message.slice(0, 500),
      })
      .eq("id", job.id);

    throw err;
  }
}
