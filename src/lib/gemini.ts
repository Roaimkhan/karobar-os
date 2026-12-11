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
export const GEMINI_TEXT_MODEL = process.env.GEMINI_TEXT_MODEL ?? "gemini-3-flash-preview";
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

  constructor(
    code: string,
    userMessage: string,
    quota: { kind: "minute" | "day"; retryAfterSeconds: number | null } | null = null,
  ) {
    // Never pass upstream text through: it can echo request headers.
    super(`gemini:${code}`);
    this.name = "GeminiError";
    this.code = code;
    this.userMessage = userMessage;
    this.quota = quota;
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
          : `Gemini rejected the request${why ? `: ${why}` : "."}`,
      );
    }
    if (res.status === 401 || res.status === 403) {
      throw new GeminiError("unauthorized", "The configured Gemini API key was rejected.");
    }
    if (res.status === 404) {
      throw new GeminiError("model_unavailable", `The model "${model}" is not available to this key.`);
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
    if (res.status === 503) {
      throw new GeminiError("model_unavailable", "Gemini is busy right now. Try again in a moment.");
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
  /** Caller-supplied ceiling. Image models are slower than text; the caller knows
   *  what the surrounding request can afford. */
  timeoutMs?: number;
}): Promise<GeminiImageResult> {
  const res = await callGemini(GEMINI_IMAGE_MODEL, {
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
      imageConfig: { aspectRatio: params.aspectRatio ?? "1:1" },
    },
  }, { timeoutMs: params.timeoutMs });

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
