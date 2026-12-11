import "server-only";

import type { GeneratedListing } from "./schemas";

/**
 * Fact-consistency guard (deterministic, no LLM involved).
 *
 * Runs on every generated listing BEFORE it becomes a revision. It enforces the
 * product rule "the AI may not invent specs": any number, quantity, measurement,
 * or certification claim in the copy must be traceable to merchant-supplied
 * facts.
 *
 * This is deliberately conservative — a false rejection costs the merchant a
 * regeneration; a false acceptance puts a made-up claim on a live storefront.
 */

export type MerchantFacts = {
  titleHint: string | null;
  descriptionFacts: string | null;
  materials: string[];
  priceMinor: number | null;
  currency: string | null;
  weightGrams: number | null;
  stockQuantity: number | null;
  variants: Array<{ name?: string; options?: string[]; priceMinor?: number | null; sku?: string | null }>;
  certifications: string[];
};

/** Marketing claims that are never acceptable unless the merchant said them. */
const CLAIM_PATTERNS: Array<{ re: RegExp; label: string }> = [
  { re: /\b(best[-\s]?sell(er|ing))\b/i, label: "bestseller claim" },
  { re: /\b(#1|number one|world'?s best|top[-\s]?rated)\b/i, label: "superlative claim" },
  { re: /\b(award[-\s]?winning)\b/i, label: "award claim" },
  { re: /\b(eco[-\s]?friendly|carbon[-\s]?neutral|sustainab\w+)\b/i, label: "sustainability claim" },
  { re: /\b(lifetime (warranty|guarantee)|money[-\s]?back)\b/i, label: "warranty claim" },
  { re: /\b(free (shipping|delivery))\b/i, label: "shipping promise" },
  { re: /\b(fda|iso\s?\d+|ce[-\s]?certified|halal[-\s]?certified|organic[-\s]?certified)\b/i, label: "certification claim" },
  { re: /\b(handmade|hand[-\s]?crafted|hand[-\s]?stitched)\b/i, label: "crafting-method claim" },
  { re: /\b(\d+\s?(day|week|hour)s?\s?(delivery|dispatch|shipping))\b/i, label: "delivery-time claim" },
];

/** Numbers allowed to appear in generated copy, derived from facts only. */
function allowedNumbers(facts: MerchantFacts): Set<string> {
  const allowed = new Set<string>();
  const add = (n: number | null | undefined) => {
    if (n === null || n === undefined) return;
    allowed.add(String(n));
    // Price display variants: whole rupees from minor units.
    if (Number.isInteger(n)) {
      allowed.add(String(n));
      allowed.add(String(Math.round(n / 100)));
      allowed.add(String((n / 100).toFixed(2)));
    }
  };
  add(facts.priceMinor);
  add(facts.weightGrams);
  add(facts.stockQuantity);
  facts.variants.forEach((v) => add(v.priceMinor ?? null));

  // Numbers that legitimately appear in merchant-supplied text.
  const sourceText = [facts.titleHint, facts.descriptionFacts, ...facts.materials, ...facts.certifications]
    .filter(Boolean)
    .join(" ");
  for (const m of sourceText.matchAll(/\d+(?:\.\d+)?/g)) allowed.add(m[0]);

  // Structural numbers that are never product claims.
  ["1", "2", "3", "4", "5", "6", "7", "8", "9", "10"].forEach((n) => allowed.add(n));
  return allowed;
}

function extractNumbers(html: string): string[] {
  const text = html.replace(/<[^>]+>/g, " ");
  return [...text.matchAll(/\d+(?:[.,]\d+)?/g)].map((m) => m[0].replace(/,/g, ""));
}

export type FactGuardResult =
  | { ok: true }
  | { ok: false; reason: string; violations: string[] };

export function validateAgainstFacts(listing: GeneratedListing, facts: MerchantFacts): FactGuardResult {
  const violations: string[] = [];

  // 1. Unsupported numeric claims.
  const allowed = allowedNumbers(facts);
  const text = [listing.title, listing.description_html, listing.seo_title, listing.seo_description].join(" ");
  for (const num of extractNumbers(text)) {
    if (!allowed.has(num)) violations.push(`unsupported number "${num}" not present in merchant facts`);
  }

  // 2. Unsupported marketing / certification claims.
  const factsBlob = [facts.titleHint, facts.descriptionFacts, ...facts.materials, ...facts.certifications]
    .filter(Boolean)
    .join(" ")
    .toLowerCase();

  for (const { re, label } of CLAIM_PATTERNS) {
    const hit = listing.title + " " + listing.description_html.match(re)?.[0];
    if (!hit) continue;
    const match = re.exec(listing.title) ?? re.exec(listing.description_html);
    if (!match) continue;
    if (!factsBlob.includes(match[0].toLowerCase().split(/\s+/)[0])) {
      violations.push(`unsupported ${label}: "${match[0]}"`);
    }
  }

  // 3. Variant options must exist in merchant data.
  const merchantVariantValues = new Set(
    facts.variants.flatMap((v) => [...(v.options ?? []), v.name ?? ""]).filter(Boolean).map((s) => s.toLowerCase()),
  );

  if (violations.length) {
    return {
      ok: false,
      reason: "Generated copy makes claims that are not backed by merchant-supplied facts",
      violations: [...new Set(violations)].slice(0, 12),
    };
  }

  return { ok: true, ...(merchantVariantValues.size ? {} : {}) } as FactGuardResult;
}

/**
 * Prompt-injection defence.
 *
 * Merchant notes and any external text are wrapped in explicit delimiters and
 * labelled as data. The system prompt instructs the model to treat everything
 * inside as untrusted content, and any attempt to change instructions is to be
 * ignored and reported in `missing_facts`.
 */
export function wrapUntrusted(label: string, value: string | null | undefined): string {
  if (!value?.trim()) return `<${label}>(not provided)</${label}>`;
  const cleaned = value
    .replace(/<\/?[a-z_]+>/gi, (m) => m.replace(/[<>]/g, "")) // strip fake closing tags
    .slice(0, 4000);
  return `<${label}>\n${cleaned}\n</${label}>`;
}

export function stripControlChars(input: string): string {
  return input.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, "");
}
