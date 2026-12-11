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
 * Provider-agnostic AI adapters.
 *
 * `mock` is deterministic: same input -> same output, which makes the demo path
 * reproducible and keeps every schema/guard test hermetic. Real providers are
 * added behind the same interface once keys exist; nothing upstream changes.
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

function mockListing(facts: MerchantFacts): GeneratedListing {
  const baseTitle = (facts.titleHint ?? "Handcrafted piece").trim().slice(0, 70);
  const materialLine = facts.materials.length
    ? `Made with ${facts.materials.slice(0, 4).join(", ")}.`
    : "";

  const paragraphs = [
    facts.descriptionFacts
      ? `<p>${escapeHtml(facts.descriptionFacts.split(/\n{2,}/)[0].slice(0, 600))}</p>`
      : `<p>${escapeHtml(baseTitle)}.</p>`,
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

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

export async function generateListing(params: {
  facts: MerchantFacts;
  tone?: string | null;
}): Promise<TextGenerationResult> {
  const provider = (process.env.AI_TEXT_PROVIDER ?? "mock").toLowerCase();
  const factsBlock = buildMerchantFactsBlock(params.facts);
  const variantBlock = buildVariantBlock(params.facts);

  const promptRedacted = {
    system: LISTING_SYSTEM_PROMPT,
    user: buildListingUserPrompt({ merchantFactsBlock: factsBlock, variantBlock, tone: params.tone }),
  };

  const started = Date.now();

  if (provider === "mock") {
    const candidate = mockListing(params.facts);
    // Mock output goes through the exact same schema gate as a real provider.
    const parsed = GeneratedListingSchema.safeParse(candidate);
    if (!parsed.success) {
      throw new AiSchemaError("Mock listing failed its own schema", parsed.error.issues);
    }
    return {
      listing: parsed.data,
      provider: "mock",
      model: "karobar-mock-v1",
      promptVersion: LISTING_PROMPT_VERSION,
      promptRedacted,
      inputTokens: 0,
      outputTokens: 0,
      latencyMs: Date.now() - started,
    };
  }

  if (provider === "openai" || provider === "anthropic") {
    return callRealTextProvider(provider, params, promptRedacted, started);
  }

  throw new Error(`Unknown AI_TEXT_PROVIDER: ${provider}`);
}

/**
 * Real provider call. Kept in one place so the guard pipeline is identical to
 * the mock path: parse -> schema -> (caller runs fact guard).
 */
async function callRealTextProvider(
  provider: "openai" | "anthropic",
  params: { facts: MerchantFacts; tone?: string | null },
  promptRedacted: { system: string; user: string },
  started: number,
): Promise<TextGenerationResult> {
  const raw = await requestCompletion(provider, promptRedacted);
  let json: unknown;
  try {
    json = JSON.parse(raw.text);
  } catch {
    throw new AiSchemaError("Model returned non-JSON output", []);
  }
  const parsed = GeneratedListingSchema.safeParse(json);
  if (!parsed.success) {
    throw new AiSchemaError("Model output failed schema validation", parsed.error.issues);
  }
  return {
    listing: parsed.data,
    provider,
    model: raw.model,
    promptVersion: LISTING_PROMPT_VERSION,
    promptRedacted,
    inputTokens: raw.inputTokens,
    outputTokens: raw.outputTokens,
    latencyMs: Date.now() - started,
  };
}

async function requestCompletion(
  provider: "openai" | "anthropic",
  prompt: { system: string; user: string },
): Promise<{ text: string; model: string; inputTokens: number; outputTokens: number }> {
  if (provider === "openai") {
    const key = process.env.OPENAI_API_KEY;
    if (!key) throw new Error("OPENAI_API_KEY missing");
    const model = process.env.OPENAI_TEXT_MODEL ?? "gpt-4.1-mini";
    const res = await fetch("https://api.openai.com/v1/chat/completions", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${key}` },
      body: JSON.stringify({
        model,
        response_format: { type: "json_object" },
        temperature: 0.4,
        messages: [
          { role: "system", content: prompt.system },
          { role: "user", content: prompt.user },
        ],
      }),
    });
    if (!res.ok) throw new Error(`OpenAI request failed (${res.status})`);
    const data = await res.json();
    return {
      text: data.choices?.[0]?.message?.content ?? "",
      model,
      inputTokens: data.usage?.prompt_tokens ?? 0,
      outputTokens: data.usage?.completion_tokens ?? 0,
    };
  }

  const key = process.env.ANTHROPIC_API_KEY;
  if (!key) throw new Error("ANTHROPIC_API_KEY missing");
  const model = process.env.ANTHROPIC_TEXT_MODEL ?? "claude-sonnet-4-5";
  const res = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-api-key": key,
      "anthropic-version": "2023-06-01",
    },
    body: JSON.stringify({
      model,
      max_tokens: 2000,
      temperature: 0.4,
      system: prompt.system,
      messages: [{ role: "user", content: prompt.user }],
    }),
  });
  if (!res.ok) throw new Error(`Anthropic request failed (${res.status})`);
  const data = await res.json();
  return {
    text: data.content?.[0]?.text ?? "",
    model,
    inputTokens: data.usage?.input_tokens ?? 0,
    outputTokens: data.usage?.output_tokens ?? 0,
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
  const provider = (process.env.AI_IMAGE_PROVIDER ?? "mock").toLowerCase();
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

  // Both mock and (future) real providers produce a *plan*; the plan is then
  // validated before any image is rendered.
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
          ? "Studio product photograph, three-quarter front angle, soft diffused key light from upper left, neutral warm-grey seamless background, subtle contact shadow, 50mm lens look, product centred and fully in frame, exact same colour and material as the source photo."
          : kind === "generated_lifestyle"
            ? "Product styled on a plain light-oak tabletop near a window, soft natural daylight, minimal neutral props that do not imply any unverified claim, shallow depth of field, product as the clear hero, same material and finish as source photo."
            : "Macro detail photograph showing surface texture and craftsmanship, raking side light, plain background, no text or labels, exact same material and colour as source photo.",
    })),
    rationale:
      "Three neutral shots: one catalogue angle, one in-context tabletop scene, one texture close-up. No props were added that imply certifications or specifications.",
  };

  const parsed = StagedImagePlanSchema.safeParse(plan);
  if (!parsed.success) throw new AiSchemaError("Image plan failed schema", parsed.error.issues);

  return {
    plan: parsed.data,
    provider: provider === "mock" ? "mock" : provider,
    model: provider === "mock" ? "karobar-mock-v1" : provider,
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
