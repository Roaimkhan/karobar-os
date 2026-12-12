import { z } from "zod";

/**
 * The structured contract for one voice turn.
 *
 * This is the ONLY shape the model is allowed to return, and it is validated
 * before anything reaches the merchant. The merge rules live here too, because
 * "don't overwrite a non-null field unless explicitly corrected" is a data rule,
 * not something to trust a model to obey.
 */
export const VoiceTurnSchema = z.object({
  transcript: z.string().max(2000).default(""),
  channel: z.enum(["shopify", "instagram", "unknown"]).default("unknown"),
  price: z.number().nonnegative().max(1_000_000_000).nullable().default(null),
  inventory: z.number().int().nonnegative().max(10_000_000).nullable().default(null),
  inferred_weight: z.string().max(40).nullable().default(null),
  title: z.string().max(200).nullable().default(null),
  description: z.string().max(4000).nullable().default(null),
  tags: z.array(z.string().max(60)).max(12).default([]),
  /**
   * The merchant's own art direction for the studio images, in their words:
   * "pehli image pe 'Eid Sale' likhna", "background warm terracotta rakho".
   * Free text, used verbatim in the image prompt.
   */
  creative_brief: z.string().max(600).nullable().default(null),
  missing_fields: z.array(z.enum(["price", "inventory", "channel"])).default([]),
  follow_up_question_urdu: z.string().max(400).nullable().default(null),
  ready_for_studio_images: z.boolean().default(false),
});

export type VoiceTurn = z.infer<typeof VoiceTurnSchema>;

/** The running draft the merchant is filling in across turns. */
export type DraftListing = {
  channel: "shopify" | "instagram" | "unknown";
  price: number | null;
  inventory: number | null;
  inferred_weight: string | null;
  title: string | null;
  description: string | null;
  tags: string[];
  creative_brief: string | null;
};

export const EMPTY_DRAFT: DraftListing = {
  channel: "unknown",
  price: null,
  inventory: null,
  inferred_weight: null,
  title: null,
  description: null,
  tags: [],
  creative_brief: null,
};

export type ChatTurn = { role: "user" | "agent"; text: string };

/**
 * Merges one model turn into the running draft.
 *
 * The rule the merchant cares about: a value they already gave is NEVER silently
 * replaced. A follow-up answer like "4500" fills the missing price and leaves
 * everything else alone. A model that hallucinates a different price on the last
 * turn cannot overwrite what the merchant actually said.
 *
 * The one exception is an explicit correction, which the model signals by
 * returning a non-null value for a field that was already filled AND the caller
 * marks as a correction turn. Without that signal a conflicting value is reported
 * rather than applied.
 */
export function mergeDraft(
  current: DraftListing,
  turn: VoiceTurn,
  opts: { allowOverwrite?: boolean } = {},
): { draft: DraftListing; conflicts: string[] } {
  const conflicts: string[] = [];
  const pick = <K extends keyof DraftListing>(key: K, incoming: DraftListing[K]) => {
    const existing = current[key];
    const incomingEmpty =
      incoming === null || (Array.isArray(incoming) && incoming.length === 0) || incoming === "unknown";

    if (incomingEmpty) return existing;

    const existingEmpty =
      existing === null || (Array.isArray(existing) && existing.length === 0) || existing === "unknown";

    if (existingEmpty) return incoming;

    if (JSON.stringify(existing) === JSON.stringify(incoming)) return existing;

    // Both present and different. Only apply when explicitly allowed.
    if (opts.allowOverwrite) return incoming;
    conflicts.push(key);
    return existing;
  };

  const draft: DraftListing = {
    channel: pick("channel", turn.channel),
    price: pick("price", turn.price),
    inventory: pick("inventory", turn.inventory),
    inferred_weight: pick("inferred_weight", turn.inferred_weight),
    title: pick("title", turn.title),
    description: pick("description", turn.description),
    tags: pick("tags", turn.tags),
    // The brief is different from every other slot: it is the one field the
    // merchant is LIKELY to change their mind about ("no, write the price
    // instead"), so a later brief always wins. Nothing downstream depends on its
    // stability, unlike price or stock.
    creative_brief: turn.creative_brief?.trim() || current.creative_brief,
  };

  return { draft, conflicts };
}

/**
 * Recomputes readiness from the MERGED draft rather than trusting the model's
 * boolean. The model can say `ready: true` while price is still null; the gate
 * must not open on that.
 */
export function evaluateReadiness(draft: DraftListing): {
  missing: Array<"price" | "inventory" | "channel">;
  ready: boolean;
} {
  const missing: Array<"price" | "inventory" | "channel"> = [];

  // Price and stock are ALWAYS required, on every channel.
  //
  // Stock used to be skipped for Instagram, which meant one wrong channel guess
  // was enough to get a Shopify listing created with no inventory at all. The
  // channel does not change the fact that a physical product has a stock count,
  // so there is no exemption any more. This is the only place readiness is
  // decided, and it reads the merged draft, never the model's own boolean.
  if (draft.price === null) missing.push("price");
  if (draft.inventory === null) missing.push("inventory");

  return { missing, ready: missing.length === 0 };
}
