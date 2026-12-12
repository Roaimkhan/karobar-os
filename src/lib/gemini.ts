import "server-only";

import { AppError } from "@/lib/errors";

/**
 * Gemini access + capability probe.
 *
 * KEY RESOLUTION RULE: `process.env.GEMINI_API_KEY` is read at call time, never
 * captured in a module constant and never cached as "missing". Adding the key and
 * restarting (which every deploy does) immediately switches the app from
 * "waiting for key" to real generation — no code change, no redeploy logic.
 *
 * Nothing in this module ever returns, logs, or embeds the key value.
 */

export const GEMINI_IMAGE_MODEL = process.env.GEMINI_IMAGE_MODEL ?? "gemini-3.1-flash-image";

/** Second choice for the studio shots, cheap tier (free tier has a bigger daily
 *  allowance per model, so it is often the only one still standing). */
export const GEMINI_IMAGE_FALLBACK_MODEL =
  process.env.GEMINI_IMAGE_FALLBACK_MODEL || "gemini-3.1-flash-lite-image";
export const GEMINI_TEXT_MODEL = process.env.GEMINI_TEXT_MODEL ?? "gemini-3-flash-preview";

/**
 * Model for the voice slot-filling conversation.
 *
 * Verified against the live key before being used: `gemini-4-hydrogen` answers,
 * while `-preview`, `-latest` and `4.0` variants return 404. Kept separate from
 * GEMINI_TEXT_MODEL so a failure in one lane never takes out the other.
 */
/** Steady small model used when the voice model is overloaded (503). */
export const GEMINI_VOICE_FALLBACK_MODEL =
  process.env.GEMINI_VOICE_FALLBACK_MODEL || "gemini-3.5-flash-lite";

export const GEMINI_VOICE_MODEL = process.env.GEMINI_VOICE_MODEL ?? "gemini-4-hydrogen";

/**
 * Last resort when the two preferred models are out of allowance.
 *
 * Free-tier quota is counted PER MODEL PER DAY, so a spent daily allowance on
 * the preferred model says nothing about the others. The cheaper the model, the
 * larger its daily allowance, so the chain ends on a small Flash-Lite rather than
 * failing the merchant's turn. It is also the right first fallback on a paid key:
 * a turn that costs $0.02 instead of $1.10 is still a good turn.
 */
export const CHEAPEST_TEXT_MODEL = process.env.GEMINI_CHEAP_MODEL || "gemini-3.1-flash-lite";
const API_ROOT = "https://generativelanguage.googleapis.com/v1beta";

export function getGeminiApiKey(): string | null {
  const key = process.env.GEMINI_API_KEY?.trim();
  return key && key.length > 10 ? key : null;
}

/** Presence-only probe, safe to expose to clients. */
export function geminiConfigured(): boolean {
  return getGeminiApiKey() !== null;
}

export function requireGeminiKey(): string {
  const key = getGeminiApiKey();
  if (!key) {
    throw new AppError(
      "gemini_not_configured",
      503,
      "AI studio images are waiting on GEMINI_API_KEY. Everything else still works.",
    );
  }
  return key;
}

export class GeminiError extends Error {
  readonly code: string;
  readonly userMessage: string;
  /**
   * Set only for 429s: WHICH quota ran out and when it comes back.
   *
   * Gemini answers a quota failure with a `QuotaFailure` detail naming the exact
   * counter (per-minute vs per-day) and a `RetryInfo` with a delay. Collapsing all
   * of that into "rate limited, try again in a moment" told merchants to wait a
   * few seconds for a daily allowance that would not return for 14 hours.
   */
  readonly quota: { kind: "minute" | "day"; retryAfterSeconds: number | null } | null;
  /** A transient upstream condition (503 overload) that is worth retrying. */
  readonly retryable: boolean;

  constructor(
    code: string,
    userMessage: string,
    quota: { kind: "minute" | "day"; retryAfterSeconds: number | null } | null = null,
    retryable = false,
  ) {
    // Never pass upstream text through: it can echo request headers.
    super(`gemini:${code}`);
    this.name = "GeminiError";
    this.code = code;
    this.userMessage = userMessage;
    this.quota = quota;
    this.retryable = retryable;
  }
}

/**
 * Reads the quota failure out of a 429 body.
 *
 * Google returns something like:
 *   details: [{ "@type": "...QuotaFailure", violations: [{ quotaId: "...PerDay..." }] },
 *             { "@type": "...RetryInfo", retryDelay: "51128s" }]
 * The `kind` decides the advice: a per-minute limit means retry shortly, a
 * per-day limit means the allowance is spent until midnight Pacific.
 */
async function parseQuota(res: Response): Promise<{
  kind: "minute" | "day";
  retryAfterSeconds: number | null;
}> {
  let kind: "minute" | "day" = "minute";
  let retryAfterSeconds: number | null = null;
  try {
    const body = (await res.json()) as {
      error?: { details?: Array<Record<string, unknown>> };
    };
    for (const det of body.error?.details ?? []) {
      const violations = det.violations as Array<{ quotaId?: string }> | undefined;
      for (const v of violations ?? []) {
        if (v.quotaId?.includes("PerDay")) kind = "day";
      }
      const delay = det.retryDelay;
      if (typeof delay === "string" && delay.endsWith("s")) {
        retryAfterSeconds = Number.parseInt(delay.slice(0, -1), 10) || null;
      }
    }
  } catch {
    // A body we cannot parse is still a 429; treat it as a short throttle.
  }
  return { kind, retryAfterSeconds };
}

type GeminiPart = { text?: string } | { inlineData: { mimeType: string; data: string } };

type GeminiResponse = {
  candidates?: Array<{
    content?: { parts?: GeminiPart[] };
    finishReason?: string;
  }>;
  promptFeedback?: { blockReason?: string };
  usageMetadata?: { promptTokenCount?: number; candidatesTokenCount?: number };
};

/**
 * Extracts a short machine reason from a Gemini error body for logs/diagnostics.
 * Never returns anything resembling a credential, and caps the length.
 */
async function upstreamReason(res: Response): Promise<string> {
  try {
    const body = (await res.json()) as { error?: { message?: string } };
    const msg = body.error?.message ?? "";
    return msg
      .replace(/\b(?:AIza|AQ\.)[A-Za-z0-9_.-]{10,}\b/g, "[redacted]")
      .slice(0, 160)
      .trim();
  } catch {
    return "";
  }
}

async function callGemini(
  model: string,
  body: Record<string, unknown>,
  opts: { timeoutMs?: number } = {},
): Promise<GeminiResponse> {
  const key = requireGeminiKey();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), opts.timeoutMs ?? 90_000);

  try {
    const res = await fetch(`${API_ROOT}/models/${model}:generateContent`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        // Header, not query string — keeps the key out of URLs and proxy logs.
        "x-goog-api-key": key,
      },
      body: JSON.stringify(body),
      signal: controller.signal,
      cache: "no-store",
    });

    if (res.status === 400) {
      // Surface a SHORT, sanitised upstream reason. Without this, "bad_request"
      // is indistinguishable from a broken payload and costs hours to debug.
      const why = await upstreamReason(res);
      throw new GeminiError(
        "bad_request",
        why.includes("image")
          ? "Gemini could not read the uploaded photo. Try a JPEG or PNG under 15 MB."
          : /file or media|empty, corrupted/.test(why)
            ? "Gemini could not read that recording or photo. A short voice clip (webm/m4a) or a JPEG/PNG works best."
            : `Gemini rejected the request${why ? `: ${why}` : "."}`,
      );
    }
    if (res.status === 401 || res.status === 403) {
      throw new GeminiError("unauthorized", "The configured Gemini API key was rejected.");
    }
    if (res.status === 404) {
      throw new GeminiError("model_unavailable", `The model "${model}" is not available to this key.`);
    }
    if (res.status === 503) {
      // Overloaded, NOT missing. Measured on gemini-4-hydrogen: roughly 2 in 5
      // requests return 503 for the same prompt. Typed separately so the caller
      // can retry instead of reporting a missing model.
      throw new GeminiError("overloaded", "The model is momentarily overloaded.", null, true);
    }
    if (res.status === 429) {
      const quota = await parseQuota(res.clone());
      throw new GeminiError(
        "rate_limited",
        quota.kind === "day"
          ? "This model's daily allowance on the current Gemini API key is used up."
          : "Gemini is briefly rate limiting us.",
        quota,
      );
    }
    if (res.status === 402) {
      // Gemini API Prepay: when the billing account's balance hits zero, every key
      // linked to it stops at once and the project does NOT fall back to free tier.
      // "Gemini returned an error" would send the merchant debugging the wrong thing.
      throw new GeminiError(
        "billing_required",
        "The Gemini API billing balance is empty, so all requests are paused until credits are added.",
      );
    }
    if (!res.ok) throw new GeminiError("upstream_error", "Gemini returned an error.");

    return (await res.json()) as GeminiResponse;
  } catch (err) {
    if (err instanceof GeminiError) throw err;
    if ((err as Error).name === "AbortError") {
      throw new GeminiError("timeout", "Gemini took too long to respond. Try again.");
    }
    // DNS failure, TLS error, sandbox egress block, etc. Must be a typed,
    // recoverable GeminiError — never an unhandled crash.
    throw new GeminiError("network_error", "Could not reach Gemini.");
  } finally {
    clearTimeout(timer);
  }
}

function textOf(res: GeminiResponse): string {
  const parts = res.candidates?.[0]?.content?.parts ?? [];
  return parts
    .map((p) => ("text" in p && p.text ? p.text : ""))
    .join("")
    .trim();
}

export type GeminiImageResult = {
  mimeType: string;
  base64: string;
  model: string;
};

/**
 * Studio product photography, conditioned on the merchant's own photo.
 * Returns the first inline image part; text-only responses are an error here.
 */
export async function generateStudioImage(params: {
  prompt: string;
  sourceImage: { base64: string; mimeType: string };
  aspectRatio?: "1:1" | "3:4" | "4:3";
  /** Pixel budget for the output. One value for every shot keeps the studio
   *  card a uniform size instead of a mix of tall and wide frames. */
  imageSize?: "1K" | "2K";
  /** Caller-supplied ceiling. Image models are slower than text; the caller knows
   *  what the surrounding request can afford. */
  timeoutMs?: number;
}): Promise<GeminiImageResult> {
  // Same model chain as the text lane: free-tier quota is per model per day, so
  // a spent image allowance on one model must not end the merchant's run.
  const models = [GEMINI_IMAGE_MODEL, GEMINI_IMAGE_FALLBACK_MODEL].filter(
    (m, i, all) => all.indexOf(m) === i,
  );
  let res: GeminiResponse | null = null;
  let lastErr: unknown = null;
  for (const model of models) {
    try {
      res = await callGemini(model, {
        contents: [
          {
            role: "user",
            parts: [
              { text: params.prompt },
              { inlineData: { mimeType: params.sourceImage.mimeType, data: params.sourceImage.base64 } },
            ],
          },
        ],
        generationConfig: {
          responseModalities: ["IMAGE"],
          imageConfig: { aspectRatio: params.aspectRatio ?? "1:1", imageSize: params.imageSize ?? "1K" },
        },
      }, { timeoutMs: params.timeoutMs });
      break;
    } catch (err) {
      lastErr = err;
      // Only a quota/overload failure on this model is worth trying another one.
      if (!(err instanceof GeminiError)) throw err;
      if (!(err.code === "rate_limited" || err.code === "overloaded" || err.code === "model_unavailable")) {
        throw err;
      }
    }
  }
  if (!res) {
    if (lastErr instanceof GeminiError) throw lastErr;
    throw new GeminiError("image_unavailable", "The image model could not be reached.");
  }

  const parts = res.candidates?.[0]?.content?.parts ?? [];
  const imagePart = parts.find(
    (p): p is { inlineData: { mimeType: string; data: string } } => "inlineData" in p && Boolean(p.inlineData?.data),
  );

  if (!imagePart) {
    const reason = res.promptFeedback?.blockReason ?? res.candidates?.[0]?.finishReason ?? "no_image";
    throw new GeminiError(`no_image:${reason}`, "Gemini did not return an image for that photo.");
  }

  return {
    mimeType: imagePart.inlineData.mimeType || "image/png",
    base64: imagePart.inlineData.data,
    model: GEMINI_IMAGE_MODEL,
  };
}

export type GeminiTextResult = {
  text: string;
  model: string;
  inputTokens: number;
  outputTokens: number;
};

/** Multimodal text/vision call (image + text parts) with JSON output enforced. */
export async function generateJsonText(params: {
  system: string;
  userParts: Array<{ text: string } | { mimeType: string; base64: string }>;
}): Promise<GeminiTextResult> {
  const res = await callGemini(GEMINI_TEXT_MODEL, {
    systemInstruction: { parts: [{ text: params.system }] },
    contents: [
      {
        role: "user",
        parts: params.userParts.map((p) =>
          "text" in p ? { text: p.text } : { inlineData: { mimeType: p.mimeType, data: p.base64 } },
        ),
      },
    ],
    generationConfig: {
      temperature: 0.4,
      responseMimeType: "application/json",
    },
  });

  const text = textOf(res);
  if (!text) throw new GeminiError("empty_response", "Gemini returned an empty response.");

  return {
    text,
    model: GEMINI_TEXT_MODEL,
    inputTokens: res.usageMetadata?.promptTokenCount ?? 0,
    outputTokens: res.usageMetadata?.candidatesTokenCount ?? 0,
  };
}


/**
 * Multi-turn JSON generation.
 *
 * The voice agent is a conversation, not a stateless completion: "4500" on turn
 * two only means something next to the photo and question from turn one. So the
 * full prior transcript is replayed as real `contents` turns (user/model
 * alternating) rather than being flattened into one prompt, and the image is
 * re-attached on every turn so the model keeps looking at the same product.
 */
export async function generateJsonConversation(params: {
  model?: string;
  system: string;
  turns: Array<{ role: "user" | "model"; parts: Array<{ text: string } | { mimeType: string; base64: string }> }>;
  temperature?: number;
}): Promise<GeminiTextResult> {
  const body = {
    systemInstruction: { parts: [{ text: params.system }] },
    contents: params.turns.map((t) => ({
      role: t.role,
      parts: t.parts.map((p) =>
        "text" in p ? { text: p.text } : { inlineData: { mimeType: p.mimeType, data: p.base64 } },
      ),
    })),
    generationConfig: {
      temperature: params.temperature ?? 0.35,
      responseMimeType: "application/json",
    },
  };

  // Measured: gemini-4-hydrogen answers 503 on roughly 2 of every 5 requests for
  // an identical prompt. A single attempt would fail a third of merchant turns,
  // so retry with backoff, then fall back once to the small Flash-Lite model,
  // which is far steadier and strong enough for slot-filling JSON.
  const primary = params.model ?? GEMINI_VOICE_MODEL;
  const chain = [primary, GEMINI_VOICE_FALLBACK_MODEL, CHEAPEST_TEXT_MODEL].filter(
    (m, i, all) => all.indexOf(m) === i,
  );

  let lastErr: unknown = null;
  for (const model of chain) {
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const res = await callGemini(model, body);
        const text = textOf(res);
        if (!text) throw new GeminiError("empty_response", "Gemini returned an empty response.");
        return {
          text,
          model,
          inputTokens: res.usageMetadata?.promptTokenCount ?? 0,
          outputTokens: res.usageMetadata?.candidatesTokenCount ?? 0,
        };
      } catch (err) {
        lastErr = err;
        if (!(err instanceof GeminiError)) throw err;

        // Daily allowance is per model, so an exhausted primary is a reason to
        // move to the next model rather than fail the merchant's turn.
        const dailyExhausted = err.code === "rate_limited" && err.quota?.kind === "day";
        if (dailyExhausted) break;

        // A 402 means the billing balance is empty: every model in every lane is
        // paused, so walking the chain only delays the same error by seconds.
        if (err.code === "billing_required") throw err;

        const worthRetrying = err.retryable || err.code === "rate_limited";
        if (!worthRetrying) throw err;
        await new Promise((r) => setTimeout(r, 350 * (attempt + 1) + Math.random() * 250));
      }
    }
  }
  // Every model in the chain is out. If the last reason was a spent daily
  // allowance, say so — "try again in a moment" would be a lie when the counter
  // only resets at midnight Pacific.
  if (lastErr instanceof GeminiError && lastErr.code === "rate_limited") {
    throw new GeminiError(
      "quota_exhausted",
      "Every Gemini model this app can use has used up its daily free-tier allowance. Add billing to the Gemini API key, or use a different key, and turns will work again.",
      lastErr.quota,
    );
  }
  throw lastErr ?? new GeminiError("overloaded", "The model is momentarily overloaded.", null, true);
}
