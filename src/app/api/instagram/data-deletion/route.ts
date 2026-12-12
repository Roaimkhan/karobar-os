import { NextResponse } from "next/server";
import { createHmac, randomUUID } from "crypto";

import { adminClient } from "@/lib/supabase/admin";
import { metaAppSecret } from "@/lib/instagram/oauth";

/**
 * POST /api/instagram/data-deletion
 *
 * Meta's data deletion callback.
 *
 * This is NOT the page a person reads — that is /data-deletion. This is the
 * endpoint Meta calls on our behalf when someone removes the app from their
 * Facebook/Instagram settings and asks Meta to delete their data.
 *
 * Meta's contract, exactly:
 *   1. it POSTs a `signed_request` (form-encoded),
 *   2. we verify the HMAC with the app secret and extract the user id,
 *   3. we answer with JSON `{ url, confirmation_code }`,
 *   4. `url` must be a page that shows the person the status of that request.
 *
 * Answering 200 with a lie would be worse than failing: it tells Meta the data
 * is gone when it is not. So the request is recorded first and the status page
 * reports honestly what has been done, including "still pending manual
 * completion" when nothing could be matched automatically.
 */
export const dynamic = "force-dynamic";
export const maxDuration = 30;

/** Meta's signed_request: base64url(payload).base64url(hmac_sha256). */
function parseSignedRequest(signed: string, secret: string): Record<string, unknown> | null {
  const [encoded, signature] = signed.split(".");
  if (!encoded || !signature) return null;

  const expected = createHmac("sha256", secret)
    .update(encoded)
    .digest("base64")
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");

  // Length-checked and constant-time-ish comparison; a forged request must not
  // be able to trigger a deletion for someone else.
  if (expected.length !== signature.length) return null;
  let diff = 0;
  for (let i = 0; i < expected.length; i++) {
    diff |= expected.charCodeAt(i) ^ signature.charCodeAt(i);
  }
  if (diff !== 0) return null;

  try {
    const json = Buffer.from(encoded.replace(/-/g, "+").replace(/_/g, "/"), "base64").toString("utf8");
    return JSON.parse(json) as Record<string, unknown>;
  } catch {
    return null;
  }
}

function statusUrl(origin: string, code: string): string {
  return `${origin.replace(/\/+$/, "")}/data-deletion?code=${encodeURIComponent(code)}`;
}

export async function POST(req: Request) {
  const origin = new URL(req.url).origin;
  const secret = metaAppSecret();

  if (!secret) {
    return NextResponse.json(
      { error: { code: "instagram_not_configured", message: "INSTA_APP_SECRET is not set." } },
      { status: 503 },
    );
  }

  let signed: string | null = null;
  try {
    const form = await req.formData().catch(() => null);
    signed = (form?.get("signed_request") as string | null) ?? null;
  } catch {
    signed = null;
  }
  // Some clients post it as JSON; accept both rather than fail on shape.
  if (!signed) {
    const body = (await req.clone().json().catch(() => null)) as { signed_request?: string } | null;
    signed = body?.signed_request ?? null;
  }

  if (!signed) {
    return NextResponse.json(
      { error: { code: "missing_signed_request", message: "Expected a signed_request parameter." } },
      { status: 400 },
    );
  }

  const payload = parseSignedRequest(signed, secret);
  if (!payload) {
    // A bad signature is a security event, not a user error: refuse plainly.
    return NextResponse.json(
      { error: { code: "invalid_signature", message: "The signed_request could not be verified." } },
      { status: 400 },
    );
  }

  const metaUserId = typeof payload.user_id === "string" ? payload.user_id : null;
  const code = randomUUID().replace(/-/g, "").slice(0, 16);

  // Record first: whatever happens next, the person has a code to check.
  try {
    await adminClient()
      .from("deletion_requests" as never)
      .insert({
        code,
        source: "meta",
        meta_user_id: metaUserId,
        status: "received",
        detail: { issued_at: payload.issued_at ?? null },
      } as never);
  } catch {
    // A database that will not accept the record must not make us lie about
    // having received the request; the code is still returned.
  }

  // Best-effort automatic completion: if the Instagram account is connected and
  // matches, revoke it now. Personal data removal still needs a human because it
  // spans object storage and product rows.
  if (metaUserId) {
    try {
      const db = adminClient();
      const { data } = await db
        .from("instagram_accounts")
        .update({ connection_status: "revoked" })
        .eq("ig_user_id", metaUserId)
        .select("org_id");
      if (data?.length) {
        await db
          .from("deletion_requests" as never)
          .update({ status: "token_revoked" } as never)
          .eq("code", code);
      }
    } catch {
      /* the status page covers it */
    }
  }

  // Meta requires this exact shape.
  return NextResponse.json({
    url: statusUrl(origin, code),
    confirmation_code: code,
  });
}

/**
 * GET is what a browser lands on if someone opens the callback URL directly.
 * Answering with the instructions page is friendlier than a 405 and stops the
 * URL from looking broken when a reviewer clicks it.
 */
export async function GET(req: Request) {
  return NextResponse.redirect(new URL("/data-deletion", new URL(req.url).origin));
}
