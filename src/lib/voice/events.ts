/**
 * The progress vocabulary for a streaming listing run.
 *
 * The merchant answers the last slot and the system is supposed to take over
 * from there — create the product, write the copy, shoot the studio images,
 * create the Shopify draft. That is a 20-60 second job, so it cannot be one
 * blocking request with a spinner: it streams progress lines as it goes, and the
 * client renders them in the chat feed.
 *
 * Kept in a shared module so the server and the UI cannot drift apart on the
 * event names.
 */
export type ListingEventName =
  | "product_created"
  | "copy_generating"
  | "copy_ready"
  | "images_generating"
  | "images_ready"
  | "images_failed"
  | "shopify_pending"
  | "shopify_created"
  | "shopify_failed"
  | "shopify_needs_reconnect"
  | "done"
  | "error";

export type ListingEvent = {
  event: ListingEventName;
  /** One short line, already written in plain English letters for the merchant. */
  message: string;
  /** Machine-readable extras: product id, staged image urls, admin url, ... */
  data?: Record<string, unknown>;
};

export type VoiceStreamEvent =
  | ({ kind: "voice" } & ListingTurnEvent)
  | ({ kind: "progress" } & ListingEvent);

export type ListingTurnEvent = {
  transcript: string;
  draft: {
    channel: "shopify" | "instagram" | "unknown";
    price: number | null;
    inventory: number | null;
    inferred_weight: string | null;
    title: string | null;
    description: string | null;
    tags: string[];
  };
  missing_fields: string[];
  ready_for_studio_images: boolean;
  follow_up_question_urdu: string | null;
  conflicts: string[];
  model: string;
  /** True when this turn opened the gate and the run below started on its own. */
  auto_started: boolean;
  /** The photo exists but storage would not return it; the turn ran text-only. */
  photo_unavailable?: boolean;
};

/** NDJSON: one JSON object per line, so partial chunks can be parsed safely. */
export function encodeEvent(event: VoiceStreamEvent): string {
  return `${JSON.stringify(event)}\n`;
}
