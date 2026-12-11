import { z } from "zod";

/**
 * The contract every listing-generation run must satisfy before a revision can
 * be shown to a merchant, let alone pushed to Shopify.
 *
 * The AI never produces price, stock, weight, or certifications. Those fields
 * are absent from the output schema on purpose — the server copies them from
 * merchant-supplied facts. Anything factual that *is* textual (descriptions,
 * materials) must trace back to the facts block, checked by validateFacts().
 */

export const GeneratedVariantSchema = z.object({
  /** Must exactly match a merchant-provided variant name. */
  optionName: z.string().min(1).max(60),
  optionValue: z.string().min(1).max(60),
});

export const GeneratedListingSchema = z.object({
  title: z.string().min(8).max(120),
  description_html: z
    .string()
    .min(40)
    .max(4000)
    // Only a safe tag subset survives sanitisation.
    .refine((html) => !/<(script|iframe|style|object|embed|form)\b/i.test(html), {
      message: "description_html contains a forbidden tag",
    }),
  tags: z.array(z.string().min(1).max(40)).max(12),
  seo_title: z.string().min(8).max(70),
  seo_description: z.string().min(20).max(160),
  /** Short, merchant-facing explanation of what the agent did and why. */
  rationale: z.string().min(10).max(600),
  /** Which supplied fact each claim came from — auditable provenance. */
  fact_citations: z
    .array(
      z.object({
        claim: z.string().min(3).max(200),
        source_fact: z.string().min(1).max(200),
      }),
    )
    .max(20)
    .default([]),
  /** Anything the merchant did NOT provide that the copy would need. */
  missing_facts: z.array(z.string().min(3).max(200)).max(10).default([]),
});

export type GeneratedListing = z.infer<typeof GeneratedListingSchema>;

export const StagedImageRequestSchema = z.object({
  kind: z.enum(["generated_angle", "generated_lifestyle", "generated_detail"]),
  prompt: z.string().min(10).max(1200),
  label: z.string().min(3).max(60),
});

export type StagedImageRequest = z.infer<typeof StagedImageRequestSchema>;

export const StagedImagePlanSchema = z.object({
  images: z.array(StagedImageRequestSchema).min(1).max(4),
  rationale: z.string().min(10).max(400),
});

export type StagedImagePlan = z.infer<typeof StagedImagePlanSchema>;

/** Hard limits so a runaway model can't burn budget. */
export const GENERATION_LIMITS = {
  maxDescriptionChars: 4000,
  maxTags: 12,
  maxImagesPerRun: 4,
  maxRetriesPerRun: 2,
} as const;
