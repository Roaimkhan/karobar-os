import "server-only";

import { adminClient } from "@/lib/supabase/admin";
import { AppError } from "@/lib/errors";
import { getShopifyClient } from "@/lib/shopify";
import { createShopifyDraftIdempotent } from "@/lib/shopify/idempotent-write";
import { signPathForAttachment } from "@/lib/previews";
import type { GeneratedListing } from "@/lib/ai/schemas";

/**
 * Executes `create_shopify_draft` jobs: takes an APPROVED preview and creates a
 * live product in Shopify with its images attached.
 *
 * Idempotency chain (three independent layers):
 *   1. job unique (job_type, dedupe_key) — one job per (preview, revision)
 *   2. shopify_write_log unique (store, operation, idempotency_key)
 *   3. products.shopify_product_id unique + marker-tag reconciliation in Shopify
 *
 * The write is explicit: this only runs when the merchant presses Upload.
 */

export function draftJobDedupeKey(previewId: string): string {
  return `create_shopify_draft:v1:${previewId}`;
}

type JobPayload = {
  productId: string;
  previewId: string;
  revisionNumber: number;
  payloadHash: string;
};

export async function enqueueDraftJob(params: {
  orgId: string;
  storeId: string;
  productId: string;
  previewId: string;
  revisionNumber: number;
  payloadHash: string;
  createdBy: string;
}): Promise<string> {
  const db = adminClient();
  const { data, error } = await db.rpc("enqueue_job", {
    p_org_id: params.orgId,
    p_store_id: params.storeId,
    p_product_id: params.productId,
    p_job_type: "create_shopify_draft",
    p_dedupe_key: draftJobDedupeKey(params.previewId),
    p_payload: {
      productId: params.productId,
      previewId: params.previewId,
      revisionNumber: params.revisionNumber,
      payloadHash: params.payloadHash,
    },
    p_created_by: params.createdBy,
  });

  if (error || !data) throw new AppError("job_enqueue_failed", 500, "Could not queue the Shopify draft.");
  return data as string;
}

/**
 * Worker entry point. Safe to call repeatedly for the same job.
 */
export async function executeCreateShopifyDraftJob(params: {
  jobId: string;
}): Promise<{ shopifyProductId: string; adminUrl: string | null; reused: boolean }> {
  const db = adminClient();

  const { data: job, error: jobErr } = await db
    .from("jobs")
    .select("*")
    .eq("id", params.jobId)
    .maybeSingle();

  if (jobErr) throw new AppError("job_lookup_failed", 500, "Could not load the job");
  if (!job) throw new AppError("job_not_found", 404, "Job not found");
  if (job.status === "succeeded") {
    const result = (job.result ?? {}) as { shopify_product_id?: string; admin_url?: string | null };
    return {
      shopifyProductId: result.shopify_product_id ?? "",
      adminUrl: result.admin_url ?? null,
      reused: true,
    };
  }

  const payload = job.payload as unknown as JobPayload;

  // --- Re-validate the approval at execution time -------------------------
  const { data: preview } = await db
    .from("product_previews")
    .select("id, org_id, product_id, revision_number, payload_hash, listing, staged_image_paths, status, approved_at")
    .eq("id", payload.previewId)
    .eq("org_id", job.org_id)
    .maybeSingle();

  if (!preview) throw new AppError("preview_not_found", 404, "Preview no longer exists");
  if (preview.status !== "approved") {
    throw new AppError("preview_not_approved", 409, "This preview has not been approved.");
  }
  // The merchant approved a hash; if content drifted, refuse to write.
  if (preview.payload_hash !== payload.payloadHash) {
    throw new AppError("preview_changed", 409, "The preview changed after approval. Please review it again.");
  }

  const { data: product } = await db
    .from("products")
    .select("id, org_id, store_id, price_minor, currency, variants, sku, title_hint, stock_quantity")
    .eq("id", payload.productId)
    .eq("org_id", job.org_id)
    .maybeSingle();
  if (!product?.store_id) throw new AppError("product_not_found", 404, "Product or store missing");

  const { data: store } = await db
    .from("stores")
    .select("id, org_id, shop_domain, connection_status")
    .eq("id", product.store_id)
    .eq("org_id", job.org_id)
    .maybeSingle();
  if (!store) throw new AppError("store_not_found", 404, "Store not found");
  if (store.connection_status !== "connected") {
    throw new AppError("store_disconnected", 409, "The Shopify connection needs to be renewed.");
  }

  const listing = preview.listing as unknown as GeneratedListing;
  const client = await getShopifyClient({
    storeId: store.id,
    orgId: job.org_id,
    shopDomain: store.shop_domain,
  });

  // --- Build the Shopify product input ------------------------------------
  // Price comes from merchant facts only. If absent we leave it unset rather
  // than inventing a number.
  const price =
    product.price_minor != null
      ? (product.price_minor / 100).toFixed(2)
      : null;

  const variants = Array.isArray(product.variants) && product.variants.length
    ? (product.variants as Array<{ name?: string; options?: string[]; sku?: string | null; priceMinor?: number | null }>)
    : [];

  // Merchant-stated stock. Shopify ignores quantity on productCreate, so this is
  // applied to the inventory level immediately after the product exists.
  const stock = product.stock_quantity != null ? Number(product.stock_quantity) : null;

  const shopifyVariants =
    variants.length > 0
      ? variants.map((v, i) => ({
          sku: v.sku ?? (product.sku ? `${product.sku}-${i + 1}` : null),
          price: v.priceMinor != null ? (v.priceMinor / 100).toFixed(2) : price,
          options: Object.fromEntries(
            (v.options ?? []).map((opt, idx) => [`Option ${idx + 1}`, opt]),
          ),
          inventory: stock,
        }))
      : [{ sku: product.sku, price, options: {}, inventory: stock }];

  // Signed, time-limited URLs so Shopify can fetch the images.
  // If image generation failed, the merchant's own upload is the only picture we
  // have — it is still a real photo and belongs on the live listing.
  let imagePaths: string[] = preview.staged_image_paths ?? [];
  if (!imagePaths.length) {
    const { data: media } = await db
      .from("product_media")
      .select("storage_path")
      .eq("product_id", product.id)
      .eq("org_id", job.org_id)
      .order("created_at", { ascending: true })
      .limit(1);
    const fallback = media?.[0]?.storage_path;
    if (fallback) imagePaths = [fallback];
  }

  const imageUrls: string[] = [];
  for (const path of imagePaths.slice(0, 10)) {
    try {
      imageUrls.push(await signPathForAttachment(path));
    } catch {
      // A single unreachable image must not block the draft.
    }
  }

  const result = await createShopifyDraftIdempotent({
    orgId: job.org_id,
    storeId: store.id,
    productId: product.id,
    revisionId: preview.id,
    requestedBy: job.created_by ?? null,
    client,
    input: {
      title: listing.title,
      descriptionHtml: listing.description_html,
      tags: listing.tags,
      status: "ACTIVE",
      seo: { title: listing.seo_title, description: listing.seo_description },
      variants: shopifyVariants,
      mediaUrls: imageUrls,
    },
  });

  // --- Record the outcome -------------------------------------------------
  await db
    .from("products")
    .update({
      status: "published",
      published_at: new Date().toISOString(),
      shopify_product_id: result.product.id,
      shopify_handle: result.product.handle,
      shopify_admin_url: result.adminUrl,
      approved_preview_id: preview.id,
      currency: product.currency ?? undefined,
    })
    .eq("id", product.id)
    .eq("org_id", job.org_id);

  await db
    .from("jobs")
    .update({
      status: "succeeded",
      result: {
        shopify_product_id: result.product.id,
        handle: result.product.handle,
        admin_url: result.adminUrl,
        reused: result.reused,
      },
      finished_at: new Date().toISOString(),
      last_error: null,
    })
    .eq("id", job.id);

  await db.from("audit_log").insert({
    org_id: job.org_id,
    actor_type: "system",
    actor_id: null,
    action: result.reused ? "shopify.draft_reused" : "shopify.draft_created",
    entity_type: "product",
    entity_id: product.id,
    after: { shopify_product_id: result.product.id, handle: result.product.handle },
    metadata: { preview_id: preview.id, job_id: job.id },
  });

  return {
    shopifyProductId: result.product.id,
    adminUrl: result.adminUrl,
    reused: result.reused,
  };
}
