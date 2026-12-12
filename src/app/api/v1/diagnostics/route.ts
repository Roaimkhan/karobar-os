import { NextResponse } from "next/server";

import { requireTenant } from "@/lib/tenancy";
import { toPublicError } from "@/lib/errors";
import {
  GEMINI_IMAGE_MODEL,
  GEMINI_TEXT_MODEL,
  GEMINI_VOICE_MODEL,
  GEMINI_VOICE_FALLBACK_MODEL,
  getGeminiApiKey,
  generateJsonConversation,
} from "@/lib/gemini";
import { getObject, storageConfigured, S3_BUCKET } from "@/lib/storage/s3";
import { adminClient } from "@/lib/supabase/admin";
import {
  authorizeUrl,
  instagramLoginMode,
  instagramScopes,
  metaOAuthConfigured,
  metaRedirectUri,
  probeInstagramAppId,
} from "@/lib/instagram/oauth";

/**
 * GET /api/v1/diagnostics
 *
 * One page that answers "why did the agent not answer?" without reading logs.
 *
 * Every dependency the voice turn touches is probed for real — the model is
 * actually called, storage is actually read — because presence of an env var
 * proves nothing. Each check returns ok / detail / hint, where hint is written
 * for the person who has to fix it (missing key, bad model name, quota).
 */
export const dynamic = "force-dynamic";
export const maxDuration = 120;

type Check = {
  name: string;
  ok: boolean;
  detail: string;
  hint?: string;
  /** Never fatal: the turn still runs, it just degrades. */
  optional?: boolean;
};

export async function GET() {
  const requestId = crypto.randomUUID();
  try {
    await requireTenant();
    const checks: Check[] = [];

    // --- text model: what a typed/spoken turn actually calls -----------------
    const key = getGeminiApiKey();
    checks.push({
      name: "gemini_key",
      ok: key !== null,
      detail: key ? `present (${key.length} chars, ...${key.slice(-4)})` : "missing",
      hint: key ? undefined : "Add GEMINI_API_KEY to the production environment and redeploy.",
    });

    if (key) {
      const started = Date.now();
      try {
        const res = await generateJsonConversation({
          system: 'Reply with JSON only: {"ok":true}',
          turns: [{ role: "user", parts: [{ text: "ping" }] }],
          temperature: 0,
        });
        checks.push({
          name: "text_model",
          ok: true,
          detail: `${res.model} answered in ${Date.now() - started} ms`,
        });
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        checks.push({
          name: "text_model",
          ok: false,
          detail: `${GEMINI_TEXT_MODEL} / ${GEMINI_VOICE_MODEL} → ${message}`.slice(0, 400),
          hint:
            message.includes("not found") || message.includes("not supported")
              ? "The model name does not exist for this API key. Check GEMINI_TEXT_MODEL and GEMINI_VOICE_MODEL."
              : message.includes("API key") || message.includes("PERMISSION_DENIED")
                ? "The key is rejected. Regenerate it in AI Studio and update GEMINI_API_KEY."
                : "See the message above; the same call is what a voice turn makes.",
        });
      }

      // --- the exact model the voice turn prefers -----------------------------
      try {
        const res = await generateJsonConversation({
          system: 'Reply with JSON only: {"ok":true}',
          turns: [{ role: "user", parts: [{ text: "ping" }] }],
          model: GEMINI_VOICE_MODEL,
          temperature: 0,
        });
        checks.push({
          name: "voice_model",
          ok: true,
          detail: `${res.model} answered`,
        });
      } catch (err) {
        checks.push({
          name: "voice_model",
          ok: false,
          optional: true,
          detail: err instanceof Error ? err.message.slice(0, 300) : "failed",
          hint: `Falls back to ${GEMINI_VOICE_FALLBACK_MODEL}, so a turn can still run — but set GEMINI_VOICE_MODEL to a model this key can reach.`,
        });
      }

      // --- image model; without it the run stops after the copy ---------------
      try {
        const res = await generateJsonConversation({
          system: 'Reply with JSON only: {"ok":true}',
          turns: [{ role: "user", parts: [{ text: "ping" }] }],
          model: GEMINI_IMAGE_MODEL,
          temperature: 0,
        });
        checks.push({
          name: "image_model",
          ok: true,
          detail: `${res.model} reachable`,
        });
      } catch (err) {
        checks.push({
          name: "image_model",
          ok: false,
          detail: err instanceof Error ? err.message.slice(0, 300) : "failed",
          hint: `The studio-image step needs ${GEMINI_IMAGE_MODEL}. If this model name is wrong, images fail after the copy is written.`,
        });
      }
    }

    // --- storage: the photo the turn reads ----------------------------------
    checks.push({
      name: "s3_config",
      ok: storageConfigured(),
      detail: storageConfigured() ? `bucket ${S3_BUCKET}, prefix ok` : "AWS_* vars missing",
      hint: storageConfigured() ? undefined : "Set AWS_S3_BUCKET, AWS_REGION and the key pair.",
    });

    if (storageConfigured()) {
      try {
        await getObject(`${crypto.randomUUID()}/_health/missing.txt`);
        checks.push({ name: "s3_read", ok: true, detail: "read ok" });
      } catch (err) {
        // NoSuchKey is the *healthy* answer here: the credentials were accepted
        // and the bucket answered. Only auth/network failures matter.
        const message = err instanceof Error ? err.message : String(err);
        const healthy = /NoSuchKey|does not exist|404/i.test(message);
        checks.push({
          name: "s3_read",
          ok: healthy,
          detail: healthy ? "credentials accepted (probe key absent, as expected)" : message.slice(0, 300),
          hint: healthy ? undefined : "See /api/v1/storage/health for the write path.",
        });
      }
    }

    // --- Instagram: the exact OAuth request Meta will receive ----------------
    checks.push({
      name: "instagram_app",
      ok: metaOAuthConfigured(),
      detail: metaOAuthConfigured()
        ? `login mode "${instagramLoginMode()}", redirect ${metaRedirectUri()}`
        : "INSTA_APP_ID / INSTA_APP_SECRET missing",
      hint: metaOAuthConfigured()
        ? undefined
        : "Add the Instagram app id and secret from Meta dashboard > Instagram > API setup.",
    });
    if (metaOAuthConfigured()) {
      const probe = await probeInstagramAppId();
      if (instagramLoginMode() === "instagram") {
        checks.push({
          name: "instagram_app_id",
          ok: probe.ok,
          detail: probe.detail,
          hint: probe.ok
            ? undefined
            : "Copy the INSTAGRAM app id from Meta dashboard > Instagram > API setup with Instagram login > Business login settings. The one at the very top of the dashboard is the Facebook app id.",
        });
      }

      const auth = authorizeUrl("diagnostic-state");
      checks.push({
        name: "instagram_scopes",
        ok: true,
        detail: `${instagramScopes().join(", ")} on ${new URL(auth).host}`,
        hint:
          instagramLoginMode() === "instagram"
            ? "These must exist in the Instagram product. If Meta says Invalid Scopes, the app is set up for Facebook Login: set INSTA_LOGIN_MODE=facebook."
            : "These must exist in Facebook Login. If Meta says Invalid Scopes, the app is set up for Instagram Login: set INSTA_LOGIN_MODE=instagram.",
      });
    }

    // --- the last few failed turns, verbatim --------------------------------
    let recentFailures: unknown[] = [];
    try {
      const { data } = await adminClient()
        .from("turn_failures" as never)
        .select("created_at,status,code,message,detail,request_id")
        .order("created_at", { ascending: false })
        .limit(8);
      recentFailures = (data as unknown[] | null) ?? [];
    } catch {
      recentFailures = [];
    }

    const blocking = checks.filter((c) => !c.ok && !c.optional);
    return NextResponse.json(
      {
        data: {
          ok: blocking.length === 0,
          blocking: blocking.map((c) => c.name),
          checks,
          recent_failures: recentFailures,
          models: {
            text: GEMINI_TEXT_MODEL,
            voice: GEMINI_VOICE_MODEL,
            voice_fallback: GEMINI_VOICE_FALLBACK_MODEL,
            image: GEMINI_IMAGE_MODEL,
          },
        },
        request_id: requestId,
      },
      { headers: { "cache-control": "no-store" } },
    );
  } catch (err) {
    const { status, body } = toPublicError(err, requestId);
    return NextResponse.json(body, { status });
  }
}
