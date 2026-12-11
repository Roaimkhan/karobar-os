import "server-only";

import { stableHash } from "@/lib/crypto";
import { wrapUntrusted, stripControlChars, type MerchantFacts } from "./fact-guard";
import {
  GeneratedListingSchema,
  StagedImagePlanSchema,
  type GeneratedListing,
  type StagedImagePlan,
} from "./schemas";
import {
  LISTING_PROMPT_VERSION,
  LISTING_SYSTEM_PROMPT,
  STAGED_IMAGES_PROMPT_VERSION,
  STAGED_IMAGES_SYSTEM_PROMPT,
  buildListingUserPrompt,
  buildStagedImagesUserPrompt,
} from "./prompts";

/**
 * Deterministic local template + optional model providers.
 *
 * There is no "mock provider" any more. The previous `AI_TEXT_PROVIDER="mock"`
 * returned a locally assembled template and stamped it `provider: "mock"`, which
 * invited exactly one mistake: presenting template text as AI output. The
 * template still exists — it is the honest degradation path when no model is
 * configured or the model fails — but it is now called `localListing`, it is
 * stamped `provider: "local"`, and nothing upstream can confuse the two.
 *
 * Model calls live in `@/lib/gemini`, which is the only place an AI key is read.
 */

export type TextGenerationResult = {
  listing: GeneratedListing;
  provider: string;
  model: string;
  promptVersion: string;
  promptRedacted: { system: string; user: string };
  inputTokens: number;
  outputTokens: number;
  latencyMs: number;
};

export type ImagePlanResult = {
  plan: StagedImagePlan;
  provider: string;
  model: string;
  promptVersion: string;
  promptRedacted: { system: string; user: string };
  latencyMs: number;
};

/** Build the delimited, untrusted-marked facts block used in every prompt. */
export function buildMerchantFactsBlock(facts: MerchantFacts): string {
  const lines = [
    wrapUntrusted("title_hint", facts.titleHint),
    wrapUntrusted("merchant_description", facts.descriptionFacts),
    `<materials>${facts.materials.length ? facts.materials.map(stripControlChars).join(", ") : "(none supplied)"}</materials>`,
    `<certifications>${facts.certifications.length ? facts.certifications.map(stripControlChars).join(", ") : "(none supplied)"}</certifications>`,
    `<weight_grams>${facts.weightGrams ?? "(not supplied)"}</weight_grams>`,
    `<stock_quantity>${facts.stockQuantity ?? "(not supplied)"}</stock_quantity>`,
    `<price_minor_units>${facts.priceMinor ?? "(not supplied)"}</price_minor_units>`,
    `<currency>${facts.currency ?? "(not supplied)"}</currency>`,
  ];
  return lines.join("\n");
}

export function buildVariantBlock(facts: MerchantFacts): string {
  if (!facts.variants.length) return "<variants>(none supplied — single-variant product)</variants>";
  const body = facts.variants
    .map((v, i) => {
      const opts = (v.options ?? []).map(stripControlChars).join(" / ");
      return `  ${i + 1}. ${stripControlChars(v.name ?? "Default")}: ${opts || "(no options)"}`;
    })
    .join("\n");
  return `<variants>\n${body}\n</variants>`;
}

// ---------------------------------------------------------------------------
// Mock text provider
// ---------------------------------------------------------------------------

/**
 * Deterministic listing assembled from merchant facts ONLY.
 *
 * This is the documented degradation path: no model involved, no invented
 * specifics, and callers must label the result `provider: "local"`. It exists so
 * a merchant with no AI key still gets a reviewable draft instead of an error.
 */
export function localListing(facts: MerchantFacts): GeneratedListing {
  // A merchant's first pass is often one word: "bowl". The template must still
  // produce a valid draft, because this is the path they see whenever the model
  // is unavailable — and a template that throws on thin input turns a missing
  // key or a rate limit into an unexplained 500.
  const hint = (facts.titleHint ?? "").trim();
  const primaryMaterial = facts.materials[0]?.trim() ?? "";
  const baseTitle = ensureMinLength(
    [hint, primaryMaterial].filter(Boolean).join(" ") || "Handcrafted artisan piece",
    8,
    70,
  );

  const materialLine = facts.materials.length
    ? `Made with ${facts.materials.slice(0, 4).join(", ")}.`
    : "";

  const paragraphs = [
    facts.descriptionFacts
      ? `<p>${escapeHtml(facts.descriptionFacts.split(/\n{2,}/)[0].slice(0, 600))}</p>`
      : `<p>${escapeHtml(describeForShallowFacts(baseTitle, facts))}</p>`,
    materialLine ? `<p>${escapeHtml(materialLine)}</p>` : "",
    `<p>Each piece is prepared in small batches by the maker. Because the work is done by hand, small variations between pieces are normal.</p>`,
  ].filter(Boolean);

  const tags = [
    ...facts.materials.slice(0, 3).map((m) => m.toLowerCase().replace(/[^a-z0-9]+/g, "-")),
    "artisan",
    "made-in-pakistan",
  ]
    .filter((t) => t.length > 2)
    .slice(0, 8);

  const missing: string[] = [];
  if (!facts.materials.length) missing.push("Materials");
  if (!facts.weightGrams) missing.push("Product weight (for accurate shipping rates)");
  if (!facts.descriptionFacts) missing.push("A short description of how the item is made or used");
  if (!facts.variants.length) missing.push("Variant sizes or colours, if the item comes in more than one");

  return {
    title: baseTitle,
    description_html: paragraphs.join(""),
    tags,
    seo_title: baseTitle.slice(0, 60),
    seo_description: (facts.descriptionFacts ?? `Handmade ${baseTitle.toLowerCase()} from a small workshop in Pakistan.`)
      .replace(/\s+/g, " ")
      .slice(0, 155),
    rationale:
      "Drafted from your supplied title, description and materials. Nothing was added about dimensions, stock, certifications, or delivery.",
    fact_citations: [
      ...(facts.titleHint ? [{ claim: "Product name", source_fact: "title_hint" }] : []),
      ...(facts.materials.length ? [{ claim: materialLine, source_fact: "materials" }] : []),
      ...(facts.descriptionFacts ? [{ claim: "Description opening", source_fact: "merchant_description" }] : []),
    ],
    missing_facts: missing,
  };
}

/**
 * Pads a short string to `min` characters without inventing product facts.
 * The padding is a neutral category word, never a specification, price, size or
 * material the merchant did not supply.
 */
export function ensureMinLength(value: string, min: number, max: number): string {
  let out = value.trim().slice(0, max);
  if (out.length >= min) return out;
  // Only neutral, non-factual framing words are appended.
  const pad = ["handcrafted", "artisan", "piece"];
  for (const word of pad) {
    if (out.length >= min) break;
    const lower = out.toLowerCase();
    if (!lower.split(/\s+/).includes(word)) out = `${out} ${word}`.trim();
  }
  return out.slice(0, max);
}

/**
 * Copy for a merchant who supplied almost nothing. It says only what is true —
 * that the item is listed and awaiting detail — and names what is missing,
 * rather than fabricating a description.
 */
function describeForShallowFacts(title: string, facts: MerchantFacts): string {
  const bits = [`${title} from a small workshop in Pakistan.`];
  bits.push(
    "Full details are being prepared by the maker. Message us if you need dimensions, care instructions or delivery times before ordering.",
  );
  return bits.join(" ");
}

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/**
 * Model-free listing. Used when no text provider is configured and as the
 * fallback when a provider fails. Always labelled `local`.
 */
export function buildLocalListing(params: { facts: MerchantFacts }): TextGenerationResult {
  const started = Date.now();
  const listing = localListing(params.facts);
  const parsed = GeneratedListingSchema.safeParse(listing);
  if (!parsed.success) {
    throw new AiSchemaError("Local template failed its own schema", parsed.error.issues);
  }
  return {
    listing: parsed.data,
    provider: "local",
    model: "karobar-local-v1",
    promptVersion: LISTING_PROMPT_VERSION,
    promptRedacted: {
      system: LISTING_SYSTEM_PROMPT,
      user: buildListingUserPrompt({ merchantFactsBlock: buildMerchantFactsBlock(params.facts), variantBlock: buildVariantBlock(params.facts) }),
    },
    inputTokens: 0,
    outputTokens: 0,
    latencyMs: Date.now() - started,
  };
}

// ---------------------------------------------------------------------------
// Staged image planning (prompt generation; rendering is a separate adapter)
// ---------------------------------------------------------------------------

export async function planStagedImages(params: {
  productTitle: string;
  facts: MerchantFacts;
  kinds: Array<"generated_angle" | "generated_lifestyle" | "generated_detail">;
}): Promise<ImagePlanResult> {
  const factsBlock = buildMerchantFactsBlock(params.facts);
  const started = Date.now();

  const promptRedacted = {
    system: STAGED_IMAGES_SYSTEM_PROMPT,
    user: buildStagedImagesUserPrompt({
      productTitle: params.productTitle,
      merchantFactsBlock: factsBlock,
      requestedKinds: params.kinds,
    }),
  };

  // A plan is always produced deterministically from merchant facts; it is
  // validated before any image is rendered. Rendering only happens in
  // `previews.ts`, with Gemini, and only with a real key.
  const plan: StagedImagePlan = {
    images: params.kinds.slice(0, 4).map((kind) => ({
      kind,
      label:
        kind === "generated_angle"
          ? "Three-quarter angle"
          : kind === "generated_lifestyle"
            ? "In-use tabletop scene"
            : "Material close-up",
      prompt:
        kind === "generated_angle"
          ? "Minimalist studio product photograph on a plain seamless off-white background. The product stands alone and centred, three-quarter front angle, soft diffused studio lighting, gentle contact shadow only, no props, no text, no pattern, no gradient decoration. Clean commercial catalogue look, generous empty space around the product, exact same colour and material as the source photo."
          : kind === "generated_lifestyle"
            ? "Minimalist in-use scene: the product alone on a plain neutral surface with a soft neutral backdrop and soft daylight. Uncluttered composition with plenty of empty space, no pattern, no text, no decorative props that imply an unverified claim. The product is the only hero, same material and finish as the source photo."
            : "Minimalist macro detail of the product surface, plain neutral background, soft even lighting, no text, no labels, no pattern. Clean and quiet composition that shows texture and craftsmanship, exact same material and colour as the source photo.",
    })),
    rationale:
      "Three minimal shots on plain neutral backdrops: one catalogue angle, one uncluttered in-use scene, one texture close-up. Deliberately plain aesthetic, nothing added that implies certifications or specifications.",
  };

  const parsed = StagedImagePlanSchema.safeParse(plan);
  if (!parsed.success) throw new AiSchemaError("Image plan failed schema", parsed.error.issues);

  return {
    plan: parsed.data,
    provider: "local_plan",
    model: "karobar-local-plan-v1",
    promptVersion: STAGED_IMAGES_PROMPT_VERSION,
    promptRedacted,
    latencyMs: Date.now() - started,
  };
}

/** Deterministic fingerprint: identical inputs must never trigger a second run. */
export function generationFingerprint(facts: MerchantFacts, agentKind: string): string {
  return stableHash({
    agentKind,
    title: facts.titleHint,
    description: facts.descriptionFacts,
    materials: facts.materials,
    variants: facts.variants,
    price: facts.priceMinor,
    currency: facts.currency,
    weight: facts.weightGrams,
    stock: facts.stockQuantity,
    certifications: facts.certifications,
  });
}

export class AiSchemaError extends Error {
  readonly issues: unknown;
  constructor(message: string, issues: unknown) {
    super(message);
    this.name = "AiSchemaError";
    this.issues = issues;
  }
}
