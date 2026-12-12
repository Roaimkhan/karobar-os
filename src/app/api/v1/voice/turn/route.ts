import { NextResponse } from "next/server";
import { z } from "zod";

import { requireTenant, assertCanMutate } from "@/lib/tenancy";
import { toPublicError, AppError } from "@/lib/errors";
import { getObject } from "@/lib/storage/s3";
import { geminiConfigured, generateJsonConversation } from "@/lib/gemini";
import { GEMINI_VOICE_MODEL, GeminiError } from "@/lib/gemini";
import {
  VoiceTurnSchema,
  EMPTY_DRAFT,
  mergeDraft,
  evaluateReadiness,
  type DraftListing,
  type ChatTurn,
} from "@/lib/voice/schema";
import { VOICE_SYSTEM_PROMPT, draftBlock, historyBlock } from "@/lib/voice/prompt";
import { runListingPipeline } from "@/lib/voice/pipeline";
import { encodeEvent, type VoiceStreamEvent } from "@/lib/voice/events";
import { recordTurnFailure } from "@/lib/turn-failures";

/**
 * POST /api/v1/voice/turn
 *
 * One turn of the Urdu voice slot-filling conversation.
 *
 * Stateless by design: the client sends the whole running draft and recent
 * history each turn. That keeps the server free of per-session state (which does
 * not survive across serverless invocations anyway) and makes every turn
 * replayable from the request body alone.
 *
 * The model is treated as untrusted. Two things are decided HERE, not by it:
 *   - the merged draft (mergeDraft never lets a settled value be overwritten)
 *   - readiness (evaluateReadiness recomputes from the merged draft, so a model
 *     that claims ready:true with a null price cannot open the studio-image gate)
 */
export const dynamic = "force-dynamic";
export const maxDuration = 300;

/**
 * Vercel caps a serverless request body at 4.5 MB and rejects anything larger
 * with a plain-text FUNCTION_PAYLOAD_TOO_LARGE *before* this handler runs. A 6 MB
 * allowance was therefore unreachable in production, so the real ceiling is set
 * below the platform limit and enforced here, where the merchant gets a JSON
 * answer they can act on.
 */
const VERCEL_PAYLOAD_LIMIT = 4_500_000;
const MAX_CLIP_BYTES = 3_200_000; // ~20s of Opus speech, base64-expanded stays < 4.5 MB

const Body = z.object({
  /** Product photo: storage path under this tenant, or an inline data URL. */
  image_path: z.string().trim().max(400).nullable().default(null),
  image_inline_base64: z.string().max(8_000_000).nullable().default(null),
  image_mime_type: z.string().max(80).nullable().default(null),
  /** Short recorded clip. */
  // The 6 MB clip ceiling is enforced below with a 413 so the merchant gets a
  // truthful "clip too long"; a zod .max() here would surface as a schema error.
  audio_base64: z.string().nullable().default(null),
  audio_mime_type: z.string().max(80).nullable().default(null),
  /** Free-typed prompt, so the flow is usable without a microphone. */
  text: z.string().trim().max(2000).nullable().default(null),
  /**
   * Storage path of the photo, repeated here even though it is also sent as
   * `image_path`, because the pipeline needs to attach it to the new product.
   */
  photo_path: z.string().trim().max(400).nullable().default(null),
  draft: z
    .object({
      channel: z.enum(["shopify", "instagram", "unknown"]).default("unknown"),
      price: z.number().nullable().default(null),
      inventory: z.number().nullable().default(null),
      inferred_weight: z.string().nullable().default(null),
      title: z.string().nullable().default(null),
      description: z.string().nullable().default(null),
      tags: z.array(z.string()).default([]),
    })
    .default(EMPTY_DRAFT),
  history: z
    .array(z.object({ role: z.enum(["user", "agent"]), text: z.string().max(2000) }))
    .max(40)
    .default([]),
});

/**
 * Devanagari is never correct here: the merchant may speak Hindi-flavoured Urdu,
 * but a Pakistani SMB listing must come back in Urdu script. The prompt asks for
 * it and the model still slips, so retry once with an explicit correction.
 */
const DEVANAGARI = /[\u0900-\u097F]/;

export async function POST(req: Request) {
  const requestId = crypto.randomUUID();
  // Kept outside the try so the failure log can be scoped even if the throw
  // happened after tenancy resolved.
  let orgId: string | null = null;
  let userId: string | null = null;
  try {
    const tenant = await requireTenant();
    orgId = tenant.orgId;
    userId = tenant.userId ?? null;
    assertCanMutate(tenant);

    const parsed = Body.safeParse((await req.json().catch(() => null)) ?? {});
    if (!parsed.success) {
      throw new AppError("invalid_body", 422, parsed.error.issues[0]?.message ?? "Invalid voice turn");
    }
    const input = parsed.data;

    if (!geminiConfigured()) {
      throw new AppError(
        "ai_unavailable",
        503,
        "The AI provider is not configured for this deployment, so voice turns cannot be processed.",
      );
    }

    if (!input.text && !input.audio_base64 && !input.image_path && !input.image_inline_base64) {
      throw new AppError("empty_turn", 422, "Nothing to process: send a photo, a clip, or some text.");
    }

    if (input.audio_base64) {
      const approxBytes = Math.floor((input.audio_base64.length * 3) / 4);
      if (approxBytes > MAX_CLIP_BYTES) {
        throw new AppError("clip_too_large", 413, "That recording is too long. Keep clips under 20 seconds.");
      }
    }

    // --- Resolve the photo -------------------------------------------------
    // A storage path must live under this tenant's prefix; the client cannot
    // point the model at another workspace's object.
    let image: { mimeType: string; base64: string } | null = null;
    /** The photo exists but storage would not return it — say so, keep going. */
    let photoUnavailable = false;

    if (input.image_path) {
      if (!input.image_path.startsWith(`${tenant.orgId}/`)) {
        throw new AppError("invalid_image_path", 422, "That photo does not belong to this workspace.");
      }
      // Object storage failing must not take the conversation down with it: the
      // merchant can still fill slots by voice. We record the problem and carry
      // on text-only rather than returning an error that looks like a dead agent.
      const stored = await getObject(input.image_path).catch((err) => {
        console.error("[voice/turn] storage read failed", requestId, err instanceof Error ? err.message : err);
        return null;
      });
      if (stored) {
        image = {
          mimeType: stored.contentType || "image/jpeg",
          base64: stored.body.toString("base64"),
        };
      } else {
        photoUnavailable = true;
      }
    } else if (input.image_inline_base64) {
      image = {
        mimeType: input.image_mime_type || "image/jpeg",
        base64: input.image_inline_base64,
      };
    }

    // --- Build the multi-turn request -------------------------------------
    const history: ChatTurn[] = input.history;

    const userParts: Array<{ text: string } | { mimeType: string; base64: string }> = [
      { text: `${draftBlock(input.draft as DraftListing)}\n\n${historyBlock(history)}` },
    ];

    // The photo is re-attached every turn so the model keeps looking at the same
    // product while the merchant answers follow-up questions about it.
    if (image) userParts.push(image);

    if (input.audio_base64) {
      userParts.push({
        mimeType: input.audio_mime_type || "audio/webm",
        base64: input.audio_base64,
      });
      userParts.push({ text: "The audio clip above is the merchant speaking this turn." });
    }

    if (input.text) {
      userParts.push({ text: `The merchant typed this turn:\n${input.text}` });
    }

    const ask = async (parts: typeof userParts) => {
      const out = await generateJsonConversation({
        model: GEMINI_VOICE_MODEL,
        system: VOICE_SYSTEM_PROMPT,
        turns: [{ role: "user", parts }],
      });
      // --- Validate, then decide -------------------------------------------
      let raw: unknown;
      try {
        raw = JSON.parse(stripFences(out.text));
      } catch {
        throw new AppError("voice_schema_rejected", 422, "The agent returned an unreadable answer. Try again.");
      }
      const parsed = VoiceTurnSchema.safeParse(raw);
      if (!parsed.success) {
        throw new AppError(
          "voice_schema_rejected",
          422,
          "The agent returned an answer in the wrong shape. Try again, or add the missing detail by typing it.",
        );
      }
      return { parsed, model: out.model };
    };

    let { parsed: turn, model } = await ask(userParts);

    // Urdu-script guard: one corrective retry, then keep a clean fallback so the
    // merchant never sees Devanagari on a Pakistani listing.
    if (DEVANAGARI.test(turn.data.follow_up_question_urdu ?? "") || DEVANAGARI.test(turn.data.transcript ?? "")) {
      try {
        const retry = await ask([
          ...userParts,
          {
            text: "Rewrite your previous answer. Any Urdu MUST be Urdu script (ا ب پ ت). Devanagari (क ख ग) is forbidden — you used it. Keep the same JSON shape and the same extracted values.",
          },
        ]);
        if (
          !DEVANAGARI.test(retry.parsed.data.follow_up_question_urdu ?? "") &&
          !DEVANAGARI.test(retry.parsed.data.transcript ?? "")
        ) {
          turn = retry.parsed;
          model = retry.model;
        }
      } catch {
        // Keep the first answer; the fallback question below is always usable.
      }
    }

    // Conflict handling: a differing value for an already-settled field is only
    // applied when the merchant explicitly corrects it. We detect that from the
    // transcript rather than trusting the model's own judgement.
    const allowOverwrite = looksLikeCorrection(input.text ?? turn.data.transcript);

    const { draft, conflicts } = mergeDraft(input.draft as DraftListing, turn.data, { allowOverwrite });
    const { missing, ready } = evaluateReadiness(draft);

    const modelQuestion = turn.data.follow_up_question_urdu ?? "";
    const followUp = ready
      ? null
      : DEVANAGARI.test(modelQuestion) || !modelQuestion.trim()
        ? fallbackQuestion(missing)
        : modelQuestion;

    // --- Stream ------------------------------------------------------------
    // The answer is NDJSON: the turn first (so the chat can render immediately),
    // then one line per pipeline step when the gate opens. A plain JSON body
    // could not do both without making the merchant wait 40s for the first byte.
    const stream = new ReadableStream<Uint8Array>({
      async start(controller) {
        const send = (event: VoiceStreamEvent) =>
          controller.enqueue(new TextEncoder().encode(encodeEvent(event)));

        try {
          send({
            kind: "voice",
            transcript: turn.data.transcript,
            draft,
            missing_fields: missing,
            // Recomputed from the merged draft, never taken from the model.
            ready_for_studio_images: ready,
            follow_up_question_urdu: followUp,
            conflicts,
            model,
            auto_started: ready && Boolean(input.photo_path),
            photo_unavailable: photoUnavailable,
          });

          // Once both numbers exist the run starts on its own. The merchant is
          // never asked to press a button to generate studio images.
          if (ready && input.photo_path) {
            for await (const event of runListingPipeline({
              orgId: tenant.orgId,
              userId: tenant.userId,
              draft,
              photoPath: input.photo_path,
              // The merchant's art direction, carried from the conversation into
              // the image prompts exactly as they said it.
              creativeBrief: draft.creative_brief ?? null,
            })) {
              send({ kind: "progress", ...event });
            }
          }
        } catch (err) {
          console.error("[voice/turn] stream", requestId, err);
          send({
            kind: "progress",
            event: "error",
            message: "The run stopped unexpectedly. Your product is saved — open it from Products.",
          });
        } finally {
          controller.close();
        }
      },
    });

    return new Response(stream, {
      status: 200,
      headers: {
        "Content-Type": "application/x-ndjson; charset=utf-8",
        "Cache-Control": "no-cache, no-transform",
        "X-Accel-Buffering": "no",
        "X-Request-Id": requestId,
      },
    });
  } catch (err) {
    // Every failure is logged with its request id AND persisted, because the
    // merchant only ever reports "it did not work" and Vercel's log UI is not
    // readable from here. The persisted row is what makes the next diagnosis a
    // lookup instead of a guess.
    console.error("[voice/turn]", requestId, err);

    const fail = (status: number, code: string, message: string, action?: string, detail?: string) => {
      const body = { error: { code, message, action, detail, requestId } };
      void recordTurnFailure({
        orgId: orgId ?? "unknown",
        userId,
        requestId,
        code,
        message,
        detail: detail ?? (err instanceof Error ? err.message : String(err)),
        status,
      });
      return NextResponse.json(body, { status });
    };

    // A provider-side rejection of the clip/photo is the merchant's input, not a
    // server crash — report it as such instead of a generic 500.
    if (err instanceof GeminiError && err.code === "bad_request") {
      return fail(422, "unreadable_media", err.userMessage, undefined, (err as Error).message);
    }

    // A spent allowance or an unreadable key is the single most likely reason a
    // turn dies on a free-tier deployment, so it gets its own plain-English body
    // instead of a generic 500 the merchant cannot act on.
    if (err instanceof GeminiError && (err.code === "quota_exhausted" || err.code === "billing_required")) {
      return fail(
        503,
        err.code,
        err.userMessage,
        "Open https://aistudio.google.com/apikey and enable billing on this key, or replace GEMINI_API_KEY with a key that still has allowance.",
      );
    }
    if (err instanceof GeminiError && (err.code === "unauthorized" || err.code === "model_unavailable")) {
      return fail(
        503,
        err.code,
        err.code === "unauthorized"
          ? "The Gemini API key on this deployment was rejected."
          : "The configured Gemini model name does not exist for this key.",
        "Check GEMINI_API_KEY and GEMINI_TEXT_MODEL in the production environment.",
      );
    }
    if (err instanceof GeminiError && err.retryable) {
      return fail(503, "ai_overloaded", "The voice model is busy right now. Say that again in a moment.");
    }
    if (err instanceof GeminiError) {
      // Anything else the provider said, said plainly: an untyped GeminiError
      // must never collapse into "the agent could not answer".
      return fail(503, err.code, err.userMessage);
    }

    const { status, body } = toPublicError(err, requestId);
    if (!(err instanceof AppError)) {
      const detail = err instanceof Error ? err.message.slice(0, 180) : "unknown error";
      const typed = body as { error: { code: string; message: string; detail?: string } };
      typed.error.code = typed.error.code || "voice_turn_failed";
      typed.error.detail = detail;
      void recordTurnFailure({
        orgId: orgId ?? "unknown",
        userId,
        requestId,
        code: typed.error.code,
        message: typed.error.message,
        detail,
        status,
      });
    }
    return NextResponse.json(body, { status });
  }
}

/** Models sometimes wrap JSON in fences despite being told not to. */
function stripFences(text: string): string {
  const t = text.trim();
  const fenced = t.match(/```(?:json)?\s*([\s\S]*?)```/);
  return (fenced ? fenced[1] : t).trim();
}

/**
 * Did the merchant explicitly correct something?
 * Kept deliberately narrow: only clear correction markers, so a vague sentence
 * does not authorise overwriting a settled price.
 */
function looksLikeCorrection(text: string): boolean {
  return /(galat|ghalat|nahi|nhi|correction|change|badal|darust|درست|غلط|نہیں|بدل)/i.test(text);
}

/**
 * Server-side fallback question.
 *
 * If the model returns ready:false but forgets the question, the merchant would
 * be stuck looking at a mic button with nothing to answer. Asking the missing
 * thing ourselves guarantees the loop can always continue.
 */
function fallbackQuestion(missing: Array<"price" | "inventory" | "channel">): string {
  // Roman Urdu in English letters: the merchant may speak Urdu, but this text is
  // read on a screen, and English letters are what the rest of the UI uses.
  if (missing.includes("price") && missing.includes("inventory")) {
    return "Is product ki price kitni hai aur kitne pieces stock mein hain?";
  }
  if (missing.includes("price")) return "Is product ki price kitni rakhni hai?";
  if (missing.includes("inventory")) return "Is product ke kitne pieces stock mein hain?";
  return "Kya aap yeh product Shopify par lagana chahte hain ya Instagram par?";
}
