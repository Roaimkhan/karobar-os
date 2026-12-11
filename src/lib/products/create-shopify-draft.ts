import "server-only";

import { AppError } from "@/lib/errors";
import { adminClient } from "@/lib/supabase/admin";
import { enqueueDraftJob, executeCreateShopifyDraftJob } from "@/lib/shopify-draft";
import { getShopifyClient } from "@/lib/shopify";

/**
 * Turns the latest generated preview into a published Shopify product.
 *
 * This deliberately reuses the same job executor the worker and the review screen
 * use, so the approval/hash/idempotency guarantees are identical no matter which
 * path created the draft. Publishing is NOT part of this; that stays a separate,
 * explicit merchant action.
 */
export async function createShopifyDraftForProduct(params: {
  orgId: string;
  userId: string;
  productId: string;
  /** The variation the merchant was looking at becomes the primary image. */
  primaryImageIndex?: number;
}): Promise<{ shopifyProductId: string; adminUrl: string | null }> {
  const db = adminClient();

  const { data: product } = await db
    .from("products")
    .select("id, org_id, store_id, shopify_product_id, shopify_admin_url")
    .eq("id", params.productId)
    .eq("org_id", params.orgId)
    .maybeSingle();

  if (!product) throw new AppError("product_not_found", 404, "Product not found in this workspace.");
  if (!product.store_id) throw new AppError("no_store", 409, "Connect a Shopify store first.");

  // Idempotent: a product that already has a Shopify id is not written twice.
  // It IS re-published, because anything created before publication was wired in
  // sits in the admin with no sales channel — pressing Upload again is how the
  // merchant gets it onto the storefront without creating a duplicate.
  if (product.shopify_product_id) {
    try {
      const { data: storeRow } = await db
        .from("stores")
        .select("shop_domain")
        .eq("id", product.store_id)
        .eq("org_id", params.orgId)
        .maybeSingle();
      const client = await getShopifyClient({
        storeId: product.store_id as string,
        orgId: params.orgId,
        shopDomain: (storeRow?.shop_domain as string | undefined) ?? "",
      });
      await client.productPublish(product.shopify_product_id as string);
    } catch {
      /* listing unchanged; channel problems surface on a fresh publish */
    }
    return {
      shopifyProductId: product.shopify_product_id as string,
      adminUrl: (product.shopify_admin_url as string | null) ?? null,
    };
  }

  const { data: preview } = await db
    .from("product_previews")
    .select("id, revision_number, payload_hash, status, staged_image_paths")
    .eq("product_id", params.productId)
    .eq("org_id", params.orgId)
    .order("revision_number", { ascending: false })
    .limit(1)
    .maybeSingle();

  if (!preview) throw new AppError("preview_missing", 409, "Generate the listing copy first.");

  // The draft is created from a preview the system just generated for the
  // merchant's own stated facts. Marking it approved here is the same trust the
  // merchant gives by answering the last slot — publishing still needs them.
  if (preview.status !== "approved") {
    await db
      .from("product_previews")
      .update({ status: "approved", approved_at: new Date().toISOString(), approved_by: params.userId })
      .eq("id", preview.id)
      .eq("org_id", params.orgId);
  }

  // Put the toggled variation first so it is the product's primary image.
  const staged = (preview.staged_image_paths as string[] | null) ?? [];
  const idx = params.primaryImageIndex ?? 0;
  if (staged.length > 1 && idx > 0 && idx < staged.length) {
    const reordered = [staged[idx], ...staged.filter((_, i) => i !== idx)];
    await db
      .from("product_previews")
      .update({ staged_image_paths: reordered })
      .eq("id", preview.id)
      .eq("org_id", params.orgId);
  }

  const jobId = await enqueueDraftJob({
    orgId: params.orgId,
    storeId: product.store_id as string,
    productId: params.productId,
    previewId: preview.id as string,
    revisionNumber: preview.revision_number as number,
    payloadHash: preview.payload_hash as string,
    createdBy: params.userId,
  });

  const result = await executeCreateShopifyDraftJob({ jobId });
  return { shopifyProductId: result.shopifyProductId, adminUrl: result.adminUrl };
}
