import { AppError } from "@/lib/errors";
import { generatePreviewForProduct } from "@/lib/previews";
import { createDraftProductForTenant } from "@/lib/products/create-draft";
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
  /** The merchant's art direction for the studio shots, verbatim. */
  creativeBrief?: string | null;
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
    data: { product_id: productId, channel: draft.channel },
  };

  // --- 2. Copy + studio images --------------------------------------------
  yield { event: "copy_generating", message: "Writing the title, description and tags…" };

  try {
    const preview = await generatePreviewForProduct({
      orgId,
      productId,
      createdBy: userId,
      forceRegenerate: false,
      creativeBrief: params.creativeBrief ?? null,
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
        message: `${preview.stagedImageUrls.length} image(s) ready.`,
        data: { image_urls: preview.stagedImageUrls },
      };
    } else {
      failed = true;
      yield {
        event: "images_failed",
        message:
          preview.imageNote?.trim() ||
          "The studio images could not be generated. Your own photo is still on the product.",
        // The upload is always staged first, so the card can still show it and the
        // publish step still sends it to Shopify even with no generated shots.
        data: { status: preview.imageStatus, image_urls: preview.stagedImageUrls },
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

  // The Shopify write is deliberately NOT here: the merchant presses "Upload to
  // Shopify" once they can see the draft and the studio images. This event just
  // says the listing is ready for that decision.
  yield {
    event: "done",
    message: failed
      ? "Ready, with a problem above. Your product and details are saved."
      : "Listing draft and studio images are ready.",
    data: {
      product_id: productId,
      ok: !failed,
      ready_to_upload: !failed,
      // Which destination the merchant chose at the start of the conversation.
      // The card uses this to label the final button: "Upload to Shopify" vs
      // "Post to Instagram".
      channel: draft.channel,
    },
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
