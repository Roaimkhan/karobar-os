import "server-only";

import { adminClient } from "@/lib/supabase/admin";
import { sha256 } from "@/lib/crypto";
import { AppError } from "@/lib/errors";
import type { ShopifyClient, ShopifyProduct, ShopifyProductCreateInput } from "./types";
import { ShopifyError } from "./types";

/**
 * Idempotent Shopify product creation.
 *
 * Three independent layers stop duplicate products:
 *
 *  1. shopify_write_log UNIQUE (store_id, operation, idempotency_key) — a second
 *     attempt with the same key reads the recorded outcome instead of writing.
 *  2. A deterministic marker tag (`karobar:{product_id}:{revision_no}`) written
 *     into the product itself, so even a lost DB row can be reconciled by
 *     querying Shopify.
 *  3. products.shopify_product_id has a UNIQUE (store_id, shopify_product_id)
 *     index, so two rows can never point at one product or vice-versa silently.
 *
 * Any change to the write key must be a deliberate, versioned decision.
 */

export function draftWriteKey(params: { productId: string; revisionId: string }): string {
  return `product-create:v1:${params.productId}:${params.revisionId}`;
}

export function markerTag(params: { productId: string; revisionId: string }): string {
  return `karobar-${params.productId.slice(0, 8)}-${params.revisionId.slice(0, 8)}`;
}

export async function createShopifyDraftIdempotent(params: {
  orgId: string;
  storeId: string;
  productId: string;
  revisionId: string;
  requestedBy: string | null;
  client: ShopifyClient;
  input: ShopifyProductCreateInput;
}): Promise<{ product: ShopifyProduct; reused: boolean; adminUrl: string | null }> {
  const { orgId, storeId, productId, revisionId, client, input } = params;
  const db = adminClient();

  const idempotencyKey = draftWriteKey({ productId, revisionId });
  const marker = markerTag({ productId, revisionId });
  const requestHash = sha256(JSON.stringify({ ...input, marker }));

  // --- Layer 1: DB claim ----------------------------------------------------
  const { data: claimed, error: claimErr } = await db
    .from("shopify_write_log")
    .insert({
      org_id: orgId,
      store_id: storeId,
      product_id: productId,
      operation: "productCreate",
      idempotency_key: idempotencyKey,
      request_hash: requestHash,
      status: "pending",
      requested_by: params.requestedBy,
    })
    .select("id")
    .maybeSingle();

  if (claimErr) {
    // 23505 = unique violation -> someone already did this write.
    if ((claimErr as { code?: string }).code === "23505") {
      const { data: prior } = await db
        .from("shopify_write_log")
        .select("status, shopify_gid, response_summary, request_hash, error_code, error_message")
        .eq("store_id", storeId)
        .eq("operation", "productCreate")
        .eq("idempotency_key", idempotencyKey)
        .maybeSingle();

      if (prior?.request_hash !== requestHash) {
        throw new AppError(
          "write_key_reused",
          409,
          "This draft was already created from different content. Create a new revision to push new details.",
        );
      }

      if (prior?.status === "succeeded" && prior.shopify_gid) {
        const existing = await client.productGet(prior.shopify_gid);
        if (existing) {
          return { product: existing, reused: true, adminUrl: existing.adminUrl };
        }
        // Recorded success but product is gone in Shopify — fall through to a
        // fresh write rather than returning a ghost.
      } else if (prior?.status === "failed") {
        // A previous hard failure: allow one more attempt by resetting the row.
        await db
          .from("shopify_write_log")
          .update({ status: "pending", error_code: null, error_message: null, finished_at: null })
          .eq("store_id", storeId)
          .eq("operation", "productCreate")
          .eq("idempotency_key", idempotencyKey);
      } else if (prior?.status === "pending") {
        throw new AppError("write_in_flight", 409, "This draft is already being created. Hang tight.");
      }
    } else {
      throw new AppError("write_log_failed", 500, "Could not record the Shopify write");
    }
  }

  // --- Layer 2: reconcile against Shopify by marker ------------------------
  const preexisting = await client.findProductByMarker(marker);
  if (preexisting) {
    await finishWrite(db, storeId, idempotencyKey, {
      status: "succeeded",
      gid: preexisting.id,
      summary: { reconciled: true, handle: preexisting.handle },
    });
    return { product: preexisting, reused: true, adminUrl: preexisting.adminUrl };
  }

  // --- Actual write ---------------------------------------------------------
  try {
    const product = await client.productCreate({
      ...input,
      status: input.status ?? "ACTIVE", // the merchant chose to publish; do not downgrade
      tags: [...new Set([...input.tags, marker])],
    });

    // Creating a product is not publishing it. `status: ACTIVE` only makes it
    // visible in the admin; without a publication the product has NO sales
    // channels and never appears on the Online Store. This is the step that puts
    // it on the storefront.
    // Verified, not assumed: `publishablePublish` reports success even when the
    // publication id is wrong, so the product is read back and checked. One retry
    // on the same product id — never a second product.
    let published = false;
    let publishError: string | null = null;
    for (let attempt = 0; attempt < 2 && !published; attempt += 1) {
      try {
        await client.productPublish(product.id);
        published = await client.isPublishedToOnlineStore(product.id);
        if (!published) publishError = "Shopify accepted the publish but the product is not on the Online Store.";
      } catch (err) {
        publishError = err instanceof Error ? err.message : "Publishing to the Online Store failed.";
      }
    }
    if (!published && publishError) {
      // Product id only — never credentials or tokens.
      console.warn(`[shopify] publish to Online Store failed for ${product.id}: ${publishError}`);
    }

    // Shopify creates every variant at 0 and ignores a quantity in productCreate,
    // so the merchant's stated stock is applied as a real inventory level here.
    // A failure on this step must not fail the publish: the product exists and is
    // live, and the merchant can still fix stock in the admin.
    for (const [i, v] of input.variants.entries()) {
      const quantity = v.inventory;
      const variant = product.variants[i];
      if (quantity == null || !variant?.inventoryItem) continue;
      try {
        await client.setInventoryLevel({
          inventoryItemId: variant.inventoryItem.id,
          available: quantity,
          reason: "correction",
        });
      } catch {
        /* stock is adjustable in the admin; do not lose the publish */
      }
    }

    await finishWrite(db, storeId, idempotencyKey, {
      status: "succeeded",
      gid: product.id,
      summary: {
        handle: product.handle,
        status: product.status,
        variants: product.variants.length,
        published,
        publish_error: publishError,
      },
    });

    if (claimed?.id) {
      await db.from("shopify_write_log").update({ product_id: productId }).eq("id", claimed.id);
    }

    return { product, reused: false, adminUrl: product.adminUrl };
  } catch (err) {
    const code = err instanceof ShopifyError ? err.code : "unknown";
    const message = err instanceof ShopifyError ? err.userMessage : "Shopify write failed";

    await finishWrite(db, storeId, idempotencyKey, {
      status: "failed",
      errorCode: code,
      errorMessage: message,
    });

    if (err instanceof ShopifyError && err.retryable) {
      throw new AppError("shopify_throttled", 503, "Shopify is busy — this will retry automatically.");
    }
    throw new AppError("shopify_write_failed", 502, message);
  }
}

async function finishWrite(
  db: ReturnType<typeof adminClient>,
  storeId: string,
  idempotencyKey: string,
  outcome:
    | { status: "succeeded"; gid: string; summary: { [key: string]: string | number | boolean | null } }
    | { status: "failed"; errorCode: string; errorMessage: string },
) {
  await db
    .from("shopify_write_log")
    .update(
      outcome.status === "succeeded"
        ? {
            status: "succeeded",
            shopify_gid: outcome.gid,
            response_summary: outcome.summary,
            finished_at: new Date().toISOString(),
          }
        : {
            status: "failed",
            error_code: outcome.errorCode,
            error_message: outcome.errorMessage,
            finished_at: new Date().toISOString(),
          },
    )
    .eq("store_id", storeId)
    .eq("operation", "productCreate")
    .eq("idempotency_key", idempotencyKey);
}
