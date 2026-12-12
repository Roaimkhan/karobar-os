import "server-only";

import { adminClient } from "@/lib/supabase/admin";
import { stableHash } from "@/lib/crypto";
import { AppError } from "@/lib/errors";
import { getObject, putObject, signedGetUrl } from "@/lib/storage/s3";
import {
  buildMerchantFactsBlock,
  buildLocalListing,
  buildVariantBlock,
  generationFingerprint,
} from "@/lib/ai";
import { validateAgainstFacts, type MerchantFacts } from "@/lib/ai/fact-guard";
import type { GeneratedListing } from "@/lib/ai/schemas";
import { GEMINI_SYSTEM_PROMPT, buildGeminiListingPrompt } from "@/lib/ai/prompts";
import {
  generateJsonText,
  generateStudioImage,
  GeminiError,
  geminiConfigured,
  GEMINI_IMAGE_MODEL,
  GEMINI_TEXT_MODEL,
} from "@/lib/gemini";
import { GeneratedListingSchema } from "@/lib/ai/schemas";
import type { ProductRow } from "@/lib/database.types";

/**
 * Preview generation: one call produces a reviewable `product_previews` row
 * containing listing copy, staged studio images, and the exact `payload_hash`
 * that an approval will be bound to.
 *
 * Provider selection is *runtime*:
 *   GEMINI_API_KEY present -> Gemini vision (copy) + Gemini image (studio shots)
 *   absent                 -> local deterministic copy + merchant's own photo
 *                             ONLY. No fabricated "studio" images, ever.
 *
 * The placeholder image adapter and its ALLOW_MOCK_FALLBACK opt-in have been
 * removed. Studio photos are real Gemini output or they do not exist, and the
 * merchant is told which, in `image_note`. `planStagedImages` survives only as
 * the deterministic prompt planner it always was; it no longer produces images
 * and is no longer called on the preview path.
 */

export const STUDIO_BUCKET = "product-media"; // legacy name; objects now live in S3

export type PreviewResult = {
  previewId: string;
  revisionNumber: number;
  payloadHash: string;
  listingProvider: "gemini" | "local";
  imageStatus: "ready" | "unavailable" | "failed";
  /** Only ever "gemini", or null. There is no placeholder state. */
  imageProvider: "gemini" | null;
  stagedImageUrls: string[];
  imageNote: string | null;
};

function factsFromProduct(product: ProductRow): MerchantFacts {
  return {
    titleHint: product.title_hint,
    descriptionFacts: product.description_facts,
    materials: product.materials ?? [],
    priceMinor: product.price_minor,
    currency: product.currency,
    weightGrams: product.weight_grams,
    stockQuantity: product.stock_quantity,
    variants: Array.isArray(product.variants)
      ? (product.variants as Array<{ name?: string; options?: string[]; priceMinor?: number | null; sku?: string | null }>)
      : [],
    certifications: product.certifications ?? [],
  };
}

/** Reads the merchant's source photo out of Storage for multimodal prompting. */
async function loadSourceImage(storagePath: string): Promise<{ base64: string; mimeType: string }> {
  const staged = await getObject(storagePath).catch(() => null);
  if (!staged) {
    throw new AppError("source_image_missing", 409, "The uploaded product photo could not be read.");
  }
  const buf = staged.body;
  if (buf.byteLength > 12 * 1024 * 1024) {
    throw new AppError("source_image_too_large", 413, "That photo is too large. Please use one under 12 MB.");
  }
  return { base64: buf.toString("base64"), mimeType: staged.contentType || "image/jpeg" };
}

/**
 * A deterministic hash over everything a merchant would consider "the content".
 * Approval stores this value; execution refuses to run if the preview's payload
 * no longer hashes to it.
 */
export function computePayloadHash(params: {
  listing: GeneratedListing;
  stagedImagePaths: string[];
  priceMinor: number | null;
  currency: string | null;
  variants: unknown;
}): string {
  return stableHash({
    title: params.listing.title,
    description: params.listing.description_html,
    tags: params.listing.tags,
    seo_title: params.listing.seo_title,
    seo_description: params.listing.seo_description,
    images: [...params.stagedImagePaths].sort(),
    priceMinor: params.priceMinor,
    currency: params.currency,
    variants: params.variants,
  });
}

// ---------------------------------------------------------------------------
// Studio image prompts
// ---------------------------------------------------------------------------

/**
 * Per-shot ceiling for studio image generation.
 *
 * The route executes inline inside a 300s serverless limit. Copy generation plus
 * uploads plus database writes need the remainder, so each shot gets this much
 * and the shots run concurrently — total wall clock stays well inside the limit
 * instead of being the sum of the parts.
 */
const IMAGE_SHOT_TIMEOUT_MS = 75_000;

/** Merchant-readable summary of why shots were dropped, without upstream noise. */
function describeShotFailure(failures: Array<PromiseRejectedResult>): string {
  if (!failures.length) return "";
  const reasons = new Set<string>();
  for (const f of failures) {
    const err = f.reason;
    if (err instanceof GeminiError) {
      if (err.code === "timeout") {
        reasons.add("they took too long");
      } else if (err.code === "rate_limited") {
        // Distinguish "wait a minute" from "wait until tomorrow". Telling a
        // merchant to retry shortly when the DAILY allowance is spent sends them
        // back to the same wall, which is how this looked like a permanent bug.
        if (err.quota?.kind === "day") {
          const hours =
            err.quota.retryAfterSeconds && err.quota.retryAfterSeconds > 0
              ? Math.max(1, Math.round(err.quota.retryAfterSeconds / 3600))
              : null;
          reasons.add(
            hours
              ? `the image allowance on this API key is used up for today (about ${hours}h until it resets)`
              : "the image allowance on this API key is used up for today",
          );
        } else {
          reasons.add("the image model is briefly rate limited");
        }
      } else {
        reasons.add(err.userMessage);
      }
    } else if (err instanceof Error && /upload_failed|storage|credential|configured/i.test(err.message)) {
      // The generation succeeded but S3 refused the bytes. This is a deployment
      // problem, not a model problem, and saying so saves an hour of guessing.
      reasons.add("the studio image could not be saved to object storage (check AWS_S3_BUCKET and the access key)");
    } else {
      reasons.add("of an unexpected error");
    }
  }
  return [...reasons].slice(0, 2).join("; ");
}

/**
 * Minimal, plain-aesthetic studio directions.
 *
 * Each shot is deliberately sparse: one product, one neutral surface, soft light,
 * nothing else in frame. Merchants read these as "clean catalogue photos", which
 * is what a marketplace listing needs — the earlier "warm lifestyle" direction
 * produced cluttered, prop-heavy images that looked nothing like a product page.
 */
const STUDIO_SHOTS = [
  {
    kind: "generated_angle" as const,
    label: "Plain studio",
    direction:
      "Clean plain studio backdrop, completely uncluttered: a seamless neutral off-white sweep with no props, no text, no pattern and no decorative gradient. The product alone and centred, straight-on with a slight three-quarter turn so the silhouette and main colours stand out, lit by soft diffused studio light with one gentle contact shadow and generous empty space around it. Primary catalogue clarity.",
  },
  {
    kind: "generated_lifestyle" as const,
    label: "Lifestyle",
    direction:
      "Place the item in a natural, believable setting that suits what it actually is — for example resting on a warm wooden shelf or table, on a woven mat, in an everyday room corner, or in the kind of place a buyer would really use it. Soft natural daylight, shallow depth of field, restrained background so scale and real-world use read instantly. Absolutely no people's faces, no text, no logos, no clutter competing with the product.",
  },
  {
    kind: "generated_detail" as const,
    label: "Close-up",
    direction:
      "A tighter, crisp close-up on the product's surface so a buyer can inspect craftsmanship: texture, stitching, glaze, print, weave or finish filling the frame, sharp focus and clean specular detail, soft even light with no raking highlights. Shallow background blur, no text, no labels, no pattern.",
  },
];

/**
 * The merchant's words, made safe to hand to an image model.
 *
 * Text rendering is the part models get wrong most often, so when the brief looks
 * like it is asking for words on the image we say explicitly that the text must
 * be spelled exactly as given, legible, and not the only subject. For anything
 * else the brief is passed through as art direction.
 */
export function buildStudioPrompt(params: {
  clause: string;
  direction: string;
  brief: string | null;
}): string {
  const { clause, direction, brief } = params;
  if (!brief) return `${clause}\n\nShot direction: ${direction}`;

  const wantsText = /write|text|caption|label|logo|poster|banner|likhna|likho|likh|lafz|naam/i.test(brief);
  const overlay = wantsText
    ? "\n\nText on the image is explicitly requested here. Render the requested words exactly as written, spelled character for character, in a clean legible typeface that suits the product, placed so it does not cover the product itself. The product stays the subject; the text must read clearly at thumbnail size."
    : "";

  return `${clause}\n\nShot direction: ${direction}\n\nThe seller's own art direction for this shot, follow it closely: ${brief}${overlay}`;
}

/** The non-negotiable fidelity clause on every studio prompt. */
function fidelityClause(params: { title: string; category: string | null; materials: string[] }): string {
  const materialLine = params.materials.length
    ? `The item is made of ${params.materials.join(", ")}.`
    : "";
  return [
    `Subject: ${params.title}.`,
    params.category ? `Category: ${params.category}.` : "",
    materialLine,
    "Reproduce the physical product in the source photo EXACTLY: same shape, proportions, silhouette, colours, pattern, finish, hardware and number of components.",
    "Do not add, remove, or embellish any feature. Do not add text, logos, labels, price tags, badges, certificates or packaging.",
    "Do not invent accessories, bundles, or a different product.",
    "Photograph it as a professional e-commerce studio shot: clean backdrop, crisp even lighting, realistic soft shadows, true-to-life colour.",
  ]
    .filter(Boolean)
    .join(" ");
}

// ---------------------------------------------------------------------------
// Main entry point
// ---------------------------------------------------------------------------

export async function generatePreviewForProduct(params: {
  orgId: string;
  productId: string;
  createdBy: string;
  forceRegenerate?: boolean;
  /**
   * The merchant's own art direction, in their words: "write 'Eid Sale' on the
   * first image", "warm terracotta background", "put the price in the corner".
   *
   * It is appended to every studio prompt (never replacing the fidelity clause,
   * which is what stops the model from inventing a different product), and it is
   * part of the fingerprint — so a re-run with different words is a new preview
   * rather than a silent reuse of the old images.
   */
  creativeBrief?: string | null;
}): Promise<PreviewResult> {
  const db = adminClient();

  const { data: product, error: pErr } = await db
    .from("products")
    .select("*")
    .eq("id", params.productId)
    .eq("org_id", params.orgId) // tenant scoping is mandatory
    .maybeSingle();

  if (pErr) throw new AppError("product_lookup_failed", 500, "Could not load the product");
  if (!product) throw new AppError("product_not_found", 404, "Product not found in this workspace");

  const row = product as ProductRow;
  const facts = factsFromProduct(row);

  const { data: media } = await db
    .from("product_media")
    .select("id, kind, storage_path")
    .eq("product_id", row.id)
    .eq("kind", "source")
    .order("created_at", { ascending: true })
    .limit(1);

  const sourcePath = media?.[0]?.storage_path ?? null;
  if (!sourcePath) {
    throw new AppError("source_image_required", 409, "Upload a product photo before generating a preview.");
  }

  const brief = params.creativeBrief?.trim() ? params.creativeBrief.trim().slice(0, 600) : null;
  const fingerprint = generationFingerprint(
    brief ? ({ ...facts, creative_brief: brief } as typeof facts) : facts,
    "product_preview",
  );
  const usingGemini = geminiConfigured();

  // --- Reuse an identical, still-valid preview -----------------------------
  if (!params.forceRegenerate) {
    const { data: existing } = await db
      .from("product_previews")
      .select("id, revision_number, payload_hash, listing_provider, image_status, image_provider, staged_image_urls, image_note")
      .eq("product_id", row.id)
      .eq("status", "draft")
      .contains("listing", { request_fingerprint: fingerprint })
      .maybeSingle();

    if (existing) {
      return {
        previewId: existing.id,
        revisionNumber: existing.revision_number,
        payloadHash: existing.payload_hash,
        listingProvider: existing.listing_provider as "gemini" | "local",
        imageStatus: existing.image_status as PreviewResult["imageStatus"],
        imageProvider: existing.image_provider as PreviewResult["imageProvider"],
        stagedImageUrls: existing.staged_image_urls ?? [],
        imageNote: existing.image_note,
      };
    }
  }

  // --- 1. Listing copy -----------------------------------------------------
  const agentRunId = await startAgentRun({
    orgId: params.orgId,
    productId: row.id,
    agentKind: "product_preview",
    provider: usingGemini ? "gemini" : "local",
    model: usingGemini ? GEMINI_TEXT_MODEL : "karobar-local-v1",
    promptVersion: usingGemini ? "gemini-listing.v1" : "local-listing.v1",
    requestFingerprint: fingerprint,
  });

  let listing: GeneratedListing;
  let listingProvider: "gemini" | "local";
  let listingModel: string | null;
  let listingRaw: unknown = null;
  // Surfaced to the merchant when Gemini was configured but failed, so the draft
  // is never mislabelled as AI-written when it fell back to the local template.
  let providerNote: string | null = null;

  try {
    if (usingGemini) {
      const source = await loadSourceImage(sourcePath);
      const userPrompt = buildGeminiListingPrompt({
        factsBlock: buildMerchantFactsBlock(facts),
        variantBlock: buildVariantBlock(facts),
        category: row.category,
        notes: row.notes,
      });

      const out = await generateJsonText({
        system: GEMINI_SYSTEM_PROMPT,
        // Vision call: the model sees the actual product, so copy matches reality.
        userParts: [{ text: userPrompt }, { mimeType: source.mimeType, base64: source.base64 }],
      });

      listingRaw = safeParseJson(out.text);
      const parsed = GeneratedListingSchema.safeParse(listingRaw);
      if (!parsed.success) {
        await failAgentRun(agentRunId, "schema_rejected", parsed.error.issues?.[0]?.message);
        throw new AppError(
          "listing_schema_rejected",
          422,
          "The AI returned an unusable listing draft. Try generating again.",
        );
      }
      listing = parsed.data;
      listingProvider = "gemini";
      listingModel = out.model;
    } else {
      // Deterministic local template from merchant facts only.
      const local = buildLocalListing({ facts });
      listing = local.listing;
      listingProvider = "local";
      listingModel = local.model;
    }
  } catch (err) {
    // Recoverable upstream problems (bad key, quota, timeout, outage) must not
    // dead-end the merchant. Fall back to the local template, keep the failure on
    // the agent_run, and label the draft honestly.
    const recoverable = isRecoverableProviderError(err);

    if (!recoverable) {
      if (agentRunId) await failAgentRun(agentRunId, "failed", (err as Error).message);
      throw err;
    }

    if (agentRunId) {
      // Record the code AND the sanitised upstream detail, so a rate limit is
      // never mistaken for a malformed payload.
      const code = (err as { code: string }).code;
      const detail = (err as { userMessage?: string }).userMessage ?? "";
      await failAgentRun(agentRunId, "failed", detail ? `${code}: ${detail}` : code);
    }

    const local = buildLocalListing({ facts });
    listing = local.listing;
    listingProvider = "local";
    listingModel = local.model;
    providerNote = isGeminiLikeError(err)
      ? `${(err as { userMessage?: string }).userMessage ?? "Gemini was unavailable."} This draft uses a local template instead — no AI images were produced.`
      : "Gemini returned an unusable draft, so a local template was used instead.";
  }

  // --- 2. Fact guard (runs for BOTH providers) ----------------------------
  const guard = validateAgainstFacts(listing, facts);
  if (!guard.ok) {
    await failAgentRun(agentRunId, "schema_rejected", guard.violations.join("; ").slice(0, 500));
    throw new AppError(
      "listing_fact_violation",
      422,
      "The draft made claims your product facts don't support, so it was blocked. Try regenerate.",
    );
  }

  // --- 3. Studio images ---------------------------------------------------
  // Images are either genuinely generated by Gemini from the merchant's own
  // photo, or they are not generated at all. There is no third option: the
  // placeholder adapter and its ALLOW_MOCK_FALLBACK switch were deleted, because
  // a stand-in image labelled "AI studio" is a lie a merchant cannot afford.
  let stagedPaths: string[] = [sourcePath]; // the merchant's own photo always leads
  let stagedUrls: string[] = [];
  let imageStatus: PreviewResult["imageStatus"] = "unavailable";
  let imageProvider: "gemini" | null = null;
  let imageModel: string | null = null;
  let imageNote: string | null =
    "AI studio photos are waiting on GEMINI_API_KEY. Your uploaded photo is used as-is.";

  if (usingGemini) {
    try {
      const source = await loadSourceImage(sourcePath);
      const clause = fidelityClause({
        title: listing.title,
        category: row.category,
        materials: facts.materials,
      });

      // Studio shots run CONCURRENTLY, not one after another.
      //
      // Sequentially, three shots at a 90-second ceiling each can need 270s, which
      // overruns the whole request and surfaces as an unexplained 500 — the
      // merchant gets nothing even though the copy step succeeded. Concurrently
      // the wall clock is the slowest single shot, and the per-request budget
      // below is what actually bounds it.
      const settled = await Promise.allSettled(
        STUDIO_SHOTS.map(async (shot) => {
          const img = await generateStudioImage({
            prompt: buildStudioPrompt({ clause, direction: shot.direction, brief }),
            sourceImage: source,
            // Uniform 1:1 at 1K for every shot — a mixed set of frames made the
            // single studio card jump size as the merchant paged through it.
            aspectRatio: "1:1",
            imageSize: "1K",
            // Leave room for the uploads and the database writes that follow.
            timeoutMs: IMAGE_SHOT_TIMEOUT_MS,
          });

          const ext = img.mimeType.includes("jpeg") ? "jpg" : "png";
          const path = `${params.orgId}/${row.id}/generated/${shot.kind}-${crypto.randomUUID().slice(0, 8)}.${ext}`;
          const buffer = Buffer.from(img.base64, "base64");

          await putObject({ path, body: buffer, contentType: img.mimeType });

          return path;
        }),
      );

      const generated = settled
        .filter((r): r is PromiseFulfilledResult<string> => r.status === "fulfilled")
        .map((r) => r.value);

      // Partial success is success. One slow or refused shot must not discard the
      // others, and must never fail the preview.
      const failures = settled.filter((r): r is PromiseRejectedResult => r.status === "rejected");

      if (generated.length) {
        // Only the generated studio shots. The merchant's upload was the input,
        // not the deliverable: it has no place in the listing's gallery.
        stagedPaths = generated;
        imageStatus = "ready";
        imageProvider = "gemini";
        imageModel = GEMINI_IMAGE_MODEL;
        const skipped = failures.length
          ? ` ${failures.length} shot${failures.length === 1 ? "" : "s"} did not finish${describeShotFailure(failures)}.`
          : "";
        imageNote = `${generated.length} studio image${generated.length === 1 ? "" : "s"} generated from your photo with ${GEMINI_IMAGE_MODEL}.${skipped}`;
      } else {
        imageStatus = "failed";
        // When the day's allowance is gone, say so in terms a merchant can act on
        // instead of inviting a retry that will fail identically every time.
        const daily = failures.some(
          (f) =>
            f.reason instanceof GeminiError &&
            f.reason.code === "rate_limited" &&
            f.reason.quota?.kind === "day",
        );
        const reason = describeShotFailure(failures) || "Gemini returned no images for this photo";
        imageNote = daily
          ? `Studio images are unavailable: ${reason}. This limit is per Gemini API key and resets daily (midnight Pacific). Enable billing on the key, or use a paid key, to generate studio images again. Your uploaded photo is still usable.`
          : `${reason[0].toUpperCase()}${reason.slice(1)}. Your uploaded photo is still usable.`;
      }
    } catch (err) {
      // Any failure here degrades to "merchant photo only" — never a 500, and
      // never a fabricated image.
      imageStatus = "failed";
      imageProvider = null;
      imageNote = isGeminiLikeError(err)
        ? `${(err as { userMessage?: string }).userMessage ?? "Gemini was unavailable."} Your uploaded photo is still usable.`
        : "Studio image generation failed. Your uploaded photo is still usable.";
    }
  }

  // --- 4. Persist the preview --------------------------------------------
  const payloadHash = computePayloadHash({
    listing,
    stagedImagePaths: stagedPaths,
    priceMinor: row.price_minor,
    currency: row.currency,
    variants: row.variants,
  });

  const { data: nextRev } = await db
    .rpc("next_preview_revision", { p_product_id: row.id })
    .maybeSingle();

  const revisionNumber = Number((nextRev as { next_preview_revision?: number } | null)?.next_preview_revision ?? 1);

  const { data: preview, error: insErr } = await db
    .from("product_previews")
    .insert({
      org_id: params.orgId,
      product_id: row.id,
      revision_number: revisionNumber,
      payload_hash: payloadHash,
      // request_fingerprint rides along inside the listing JSON so an identical
      // regeneration can reuse this preview instead of stacking revisions.
      listing: { ...listing, request_fingerprint: fingerprint },
      listing_provider: listingProvider,
      listing_model: listingModel,
      source_image_path: sourcePath,
      staged_image_paths: stagedPaths,
      staged_image_urls: stagedUrls,
      image_status: imageStatus,
      image_provider: imageProvider,
      image_model: imageModel,
      image_note: imageNote,
      status: "draft",
      agent_run_id: agentRunId,
      created_by: params.createdBy,
    })
    .select("id")
    .single();

  if (insErr || !preview) {
    // 23505 on (product_id, payload_hash) => identical content already exists.
    if ((insErr as { code?: string })?.code === "23505") {
      const { data: dup } = await db
        .from("product_previews")
        .select("id, revision_number, payload_hash, listing_provider, image_status, image_provider, staged_image_urls, image_note")
        .eq("product_id", row.id)
        .eq("payload_hash", payloadHash)
        .maybeSingle();
      if (dup) {
        return {
          previewId: dup.id,
          revisionNumber: dup.revision_number,
          payloadHash: dup.payload_hash,
          listingProvider: dup.listing_provider as "gemini" | "local",
          imageStatus: dup.image_status as PreviewResult["imageStatus"],
          imageProvider: dup.image_provider as PreviewResult["imageProvider"],
          stagedImageUrls: dup.staged_image_urls ?? [],
          imageNote: dup.image_note,
        };
      }
    }
    await failAgentRun(agentRunId, "failed", "preview_insert_failed");
    throw new AppError("preview_save_failed", 500, "Could not save the preview.");
  }

  // Signed URLs for the UI (bucket is private).
  stagedUrls = await signPaths(stagedPaths);

  await db
    .from("product_previews")
    .update({ staged_image_urls: stagedUrls })
    .eq("id", preview.id);

  await db
    .from("products")
    .update({ status: "needs_review" })
    .eq("id", row.id)
    .eq("org_id", params.orgId);

  await succeedAgentRun(agentRunId);

  await db.from("audit_log").insert({
    org_id: params.orgId,
    actor_type: "agent",
    actor_id: null,
    action: "preview.generated",
    entity_type: "product_preview",
    entity_id: preview.id,
    after: {
      revision_number: revisionNumber,
      listing_provider: listingProvider,
      image_status: imageStatus,
      image_provider: imageProvider,
    },
    metadata: { product_id: row.id },
  });

  return {
    previewId: preview.id,
    revisionNumber,
    payloadHash,
    listingProvider,
    imageStatus,
    imageProvider,
    stagedImageUrls: stagedUrls,
    imageNote: providerNote ? `${providerNote} ${imageNote ?? ""}`.trim() : imageNote,
  };
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

export async function signPaths(paths: string[], expiresIn = 3600): Promise<string[]> {
  const out: string[] = [];
  for (const path of paths) {
    try {
      out.push(await signedGetUrl(path, expiresIn));
    } catch {
      // One unreachable object must not blank the whole gallery.
    }
  }
  return out;
}

export async function signPathForAttachment(path: string): Promise<string> {
  // Longer window: Shopify fetches the URL asynchronously when ingesting media.
  return signedGetUrl(path, 60 * 60 * 24);
}

/**
 * True for anything Gemini-shaped, including cross-realm errors (Next bundles
 * server code, so `instanceof` can fail). Duck-typed on the fields we control.
 */
function isGeminiLikeError(err: unknown): boolean {
  if (err instanceof GeminiError) return true;
  const e = err as { name?: string; code?: string; message?: string } | null;
  if (!e || typeof e.code !== "string") return false;
  return (e.name === "GeminiError" || e.name === "Error") && Boolean(e.message?.startsWith("gemini:"));
}

const RECOVERABLE_PROVIDER_CODES = [
  "unauthorized",
  "model_unavailable",
  "rate_limited",
  "timeout",
  "network_error",
  "upstream_error",
  "empty_response",
  "listing_schema_rejected",
];

function isRecoverableProviderError(err: unknown): boolean {
  const e = err as { code?: string } | null;
  if (!e || typeof e.code !== "string") return false;
  return isGeminiLikeError(err) || RECOVERABLE_PROVIDER_CODES.includes(e.code);
}

function safeParseJson(text: string): unknown {
  const cleaned = text
    .trim()
    .replace(/^```(?:json)?/i, "")
    .replace(/```$/, "")
    .trim();
  try {
    return JSON.parse(cleaned);
  } catch {
    // Model sometimes wraps JSON in prose; take the outermost object.
    const start = cleaned.indexOf("{");
    const end = cleaned.lastIndexOf("}");
    if (start >= 0 && end > start) {
      try {
        return JSON.parse(cleaned.slice(start, end + 1));
      } catch {
        /* fall through */
      }
    }
    return null;
  }
}

async function startAgentRun(params: {
  orgId: string;
  productId: string;
  agentKind: string;
  provider: string;
  model: string | null;
  promptVersion: string;
  requestFingerprint: string;
  jobId?: string | null;
}): Promise<string | null> {
  const db = adminClient();
  const { data } = await db
    .from("agent_runs")
    .insert({
      org_id: params.orgId,
      product_id: params.productId,
      job_id: params.jobId ?? null,
      agent_kind: params.agentKind,
      provider: params.provider,
      model: params.model,
      prompt_version: params.promptVersion,
      request_fingerprint: params.requestFingerprint,
      status: "running",
    })
    .select("id")
    .maybeSingle();
  return data?.id ?? null;
}

async function succeedAgentRun(id: string | null) {
  if (!id) return;
  await adminClient()
    .from("agent_runs")
    .update({ status: "succeeded", finished_at: new Date().toISOString() })
    .eq("id", id);
}

async function failAgentRun(id: string | null, status: "failed" | "schema_rejected", reason?: string) {
  if (!id) return;
  await adminClient()
    .from("agent_runs")
    .update({
      status,
      rejection_reason: reason?.slice(0, 500) ?? null,
      finished_at: new Date().toISOString(),
    })
    .eq("id", id);
}
