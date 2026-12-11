import { AppError } from "@/lib/errors";
import { generatePreviewForProduct } from "@/lib/previews";
import { createDraftProductForTenant } from "@/lib/products/create-draft";
import { createShopifyDraftForProduct } from "@/lib/products/create-shopify-draft";
import type { DraftListing } from "@/lib/voice/schema";
import type { ListingEvent } from "@/lib/voice/events";

/**
 * The post-gate run: product -> copy -> studio images -> Shopify draft.
 *
 * This used to be three separate button presses in the UI, threaded by an id the
 * client read from the wrong field. It now lives here, on the server, driven by
 * facts the merchant has already stated — so there is no id for the client to
 * mishandle, and no button to press once the last number is in.
 *
 * Every step yields an event. The caller streams them; nothing is reported as
 * done until it actually is.
 */
export async function* runListingPipeline(params: {
  orgId: string;
  userId: string;
  draft: DraftListing;
  photoPath: string | null;
}): AsyncGenerator<ListingEvent> {
  const { orgId, userId, draft, photoPath } = params;

  // The gate has two halves, and this is the deterministic one. Even if a caller
  // gets here with an incomplete draft, no product is created.
  if (draft.price === null || draft.inventory === null) {
    yield {
      event: "error",
      message: "Price and stock are both needed before a listing can be created.",
    };
    return;
  }

  // A run that failed a step must never end on "Done." — the chat feed is the
  // only place the merchant learns what happened.
  let failed = false;

  // --- 1. Product record ---------------------------------------------------
  // Nothing downstream validates an id that does not exist any more: the id comes
  // back from the insert, never from the client.
  let productId: string;
  try {
    const created = await createDraftProductForTenant({
      orgId,
      userId,
      titleHint: draft.title?.trim() || "New product",
      descriptionFacts: draft.description ?? null,
      materials: draft.tags ?? [],
      priceMinor: Math.round(draft.price * 100),
      stockQuantity: draft.inventory,
      weightGrams: gramsFromWeight(draft.inferred_weight),
      sourceImagePath: photoPath,
    });
    productId = created.productId;
  } catch (err) {
    yield {
      event: "error",
      message:
        err instanceof AppError
          ? err.message
          : "The product record could not be created. Nothing was changed.",
    };
    return;
  }

  yield {
    event: "product_created",
    message: "Product record created.",
    data: { product_id: productId },
  };

  // --- 2. Copy + studio images --------------------------------------------
  yield { event: "copy_generating", message: "Writing the title, description and tags…" };

  try {
    const preview = await generatePreviewForProduct({
      orgId,
      productId,
      createdBy: userId,
      forceRegenerate: false,
    });

    yield {
      event: "copy_ready",
      message: "Listing copy is ready.",
      data: { preview_id: preview.previewId, provider: preview.listingProvider },
    };

    if (preview.imageStatus === "ready") {
      // PreviewResult already carries signed urls for the staged images.
      yield {
        event: "images_ready",
        message: `${preview.stagedImageUrls.length} studio image(s) ready.`,
        data: { image_urls: preview.stagedImageUrls },
      };
    } else {
      failed = true;
      yield {
        event: "images_failed",
        message:
          preview.imageNote?.trim() ||
          "The studio images could not be generated. Your own photo is still on the product.",
        data: { status: preview.imageStatus },
      };
    }
  } catch (err) {
    yield {
      event: "error",
      message:
        err instanceof AppError
          ? err.message
          : "Draft generation failed before anything was saved. Your product is still there — open it from Products.",
      data: { product_id: productId },
    };
    return;
  }

  // --- 3. Shopify DRAFT ----------------------------------------------------
  // Creating the product in the store is a separate, deliberate step: it stays a
  // DRAFT in Shopify and is never published here.
  yield { event: "shopify_pending", message: "Creating the product in Shopify as a draft…" };

  try {
    const result = await createShopifyDraftForProduct({ orgId, userId, productId });
    yield {
      event: "shopify_created",
      message: "Shopify draft created. Nothing is live on your storefront yet.",
      data: { admin_url: result.adminUrl ?? null, shopify_product_id: result.shopifyProductId },
    };
  } catch (err) {
    // The product and its images still exist locally; only the store write failed.
    // This must NOT be reported as an image failure — that is what made a store
    // problem look like a studio problem in the chat feed.
    failed = true;
    yield {
      event: "shopify_failed",
      message:
        err instanceof AppError
          ? err.message
          : "The Shopify draft could not be created. Your product and images are safe — retry from the product page.",
      data: { product_id: productId },
    };
  }

  yield {
    event: "done",
    message: failed
      ? "Finished with a problem above. Your product is saved — open it to retry the failed step."
      : "All done.",
    data: { product_id: productId, ok: !failed },
  };
}

/**
 * "350 g", "1.2 kg", "500 grams" -> grams.
 * Returns undefined rather than guessing; a wrong shipping weight is worse than
 * a missing one, and the merchant can type it on the product page.
 */
export function gramsFromWeight(value: string | null): number | undefined {
  if (!value) return undefined;
  const m = value.toLowerCase().match(/([0-9]+(?:\.[0-9]+)?)\s*(kg|kilo|kgs|g|gram|grams|gm)?/);
  if (!m) return undefined;
  const n = Number.parseFloat(m[1]);
  if (!Number.isFinite(n) || n <= 0) return undefined;
  const unit = m[2] ?? "g";
  const grams = unit.startsWith("k") ? n * 1000 : n;
  return Math.round(grams) > 0 ? Math.round(grams) : undefined;
}
