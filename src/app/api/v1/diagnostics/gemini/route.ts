import { NextResponse } from "next/server";

import { requireTenant } from "@/lib/tenancy";
import { toPublicError } from "@/lib/errors";
import { geminiConfigured, GEMINI_IMAGE_MODEL, GEMINI_TEXT_MODEL } from "@/lib/gemini";

/**
 * GET /api/v1/diagnostics/gemini
 *
 * Answers one question the rest of the app could not: is the configured Gemini key
 * USABLE right now, or merely present?
 *
 * `capabilities` reports `geminiConfigured`, which is only "is there a non-empty
 * string". A key with an exhausted daily quota, an empty prepay balance, or a
 * revoked project all report `ok` there and then fail on every real request — which
 * is exactly how "the image model is rate limited" looked like a permanent bug.
 *
 * This makes ONE minimal text call (the cheapest possible) and reports what Google
 * actually said. It deliberately does not touch the image model: that costs money
 * per call and would make a diagnostic expensive enough not to run.
 *
 * The key itself is never returned, echoed, or logged.
 */
export const dynamic = "force-dynamic";

const KEY = () => (process.env.GEMINI_API_KEY ?? "").trim();

export async function GET() {
  const requestId = crypto.randomUUID();
  try {
    await requireTenant();

    if (!geminiConfigured()) {
      return NextResponse.json({
        data: {
          configured: false,
          usable: false,
          reason: "GEMINI_API_KEY is not set for this deployment.",
        },
        request_id: requestId,
      });
    }

    const started = Date.now();
    const res = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/${GEMINI_TEXT_MODEL}:generateContent`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-goog-api-key": KEY() },
        body: JSON.stringify({ contents: [{ parts: [{ text: "ok" }] }] }),
      },
    );

    if (res.ok) {
      return NextResponse.json({
        data: {
          configured: true,
          usable: true,
          text_model: GEMINI_TEXT_MODEL,
          image_model: GEMINI_IMAGE_MODEL,
          latency_ms: Date.now() - started,
        },
        request_id: requestId,
      });
    }

    // Reduce Google's response to the two facts that decide what to do next.
    let kind: "billing" | "daily_quota" | "minute_quota" | "unauthorized" | "other" = "other";
    let retryAfterSeconds: number | null = null;

    if (res.status === 402) {
      kind = "billing";
    } else if (res.status === 401 || res.status === 403) {
      kind = "unauthorized";
    } else if (res.status === 429) {
      kind = "minute_quota";
      try {
        const body = (await res.json()) as { error?: { details?: Array<Record<string, unknown>> } };
        for (const det of body.error?.details ?? []) {
          const violations = det.violations as Array<{ quotaId?: string }> | undefined;
          for (const v of violations ?? []) {
            if (v.quotaId?.includes("PerDay")) kind = "daily_quota";
          }
          const delay = det.retryDelay;
          if (typeof delay === "string" && delay.endsWith("s")) {
            retryAfterSeconds = Number.parseInt(delay.slice(0, -1), 10) || null;
          }
        }
      } catch {
        // Unparseable body is still a 429.
      }
    }

    const explain: Record<typeof kind, string> = {
      billing: "The Gemini API prepay balance is empty. Add credits in AI Studio billing.",
      daily_quota:
        "This project is still on the FREE tier and its daily allowance is spent. Billing is not linked to the project that owns this key.",
      minute_quota: "Briefly throttled. Retry shortly.",
      unauthorized: "The key was rejected. It may be revoked or from a different project.",
      other: `Gemini returned HTTP ${res.status}.`,
    };

    return NextResponse.json({
      data: {
        configured: true,
        usable: false,
        text_model: GEMINI_TEXT_MODEL,
        image_model: GEMINI_IMAGE_MODEL,
        http_status: res.status,
        reason_code: kind,
        reason: explain[kind],
        retry_after_seconds: retryAfterSeconds,
      },
      request_id: requestId,
    });
  } catch (err) {
    const { status, body } = toPublicError(err, requestId);
    return NextResponse.json(body, { status });
  }
}
