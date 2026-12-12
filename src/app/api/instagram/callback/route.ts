import { NextResponse } from "next/server";

import { toPublicError, AppError } from "@/lib/errors";
import {
  consumeInstagramState,
  exchangeCodeForLongLivedToken,
  metaOAuthConfigured,
  resolveInstagramAccount,
  saveInstagramAccount,
  instagramScopes,
} from "@/lib/instagram/oauth";

/**
 * GET /api/instagram/callback
 *
 * Order matters:
 *   1. consume the single-use state FIRST — the org comes from that row, never
 *      from the query string, so a forged callback cannot attach an account to
 *      someone else's workspace,
 *   2. Meta's `error`/`error_description` is handled before any token talk,
 *   3. exchange the code, then upgrade to a long-lived token,
 *   4. resolve the account for the active login family (Instagram Login: /me on
 *      graph.instagram.com; Facebook Login: the instagram_business_account
 *      behind the granted Page),
 *   5. seal the token and store it, then redirect to /agent?instagram=connected.
 *
 * Every outcome is a redirect back into the app with a short reason code — the
 * browser never sees a token, and a failure never strands the seller on a JSON
 * error page.
 */
export const dynamic = "force-dynamic";

function back(origin: string, params: Record<string, string>): NextResponse {
  const url = new URL("/agent", origin);
  for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);
  return NextResponse.redirect(url);
}

export async function GET(req: Request) {
  const url = new URL(req.url);
  const origin = url.origin;
  const requestId = crypto.randomUUID();

  const error = url.searchParams.get("error");
  const errorDescription = url.searchParams.get("error_description");
  const code = url.searchParams.get("code");
  const state = url.searchParams.get("state");

  if (error) {
    return back(origin, {
      instagram: "error",
      reason: error === "access_denied" ? "cancelled" : (errorDescription ?? error).slice(0, 120),
    });
  }
  if (!code || !state) {
    return back(origin, { instagram: "error", reason: "missing_code_or_state" });
  }
  if (!metaOAuthConfigured()) {
    return back(origin, { instagram: "error", reason: "instagram_not_configured" });
  }

  try {
    // 1. Single use, 15 minutes, bound to org + user at /connect.
    const { orgId, userId } = await consumeInstagramState(state);

    // 2-3. Code -> short-lived token -> long-lived token.
    const { token, expiresAt } = await exchangeCodeForLongLivedToken(code);

    // 4. The IG account that can actually publish.
    const account = await resolveInstagramAccount(token, instagramScopes());

    // 5. Seal + persist, then land on the workspace.
    const saved = await saveInstagramAccount({ orgId, userId, account, tokenExpiresAt: expiresAt });

    return back(origin, {
      instagram: "connected",
      ...(saved.username ? { ig: saved.username } : {}),
    });
  } catch (err) {
    if (err instanceof AppError) {
      // A bare code ("token_exchange_failed") tells the merchant nothing. The
      // code rides along for us, the message is what they read.
      return back(origin, {
        instagram: "error",
        reason: err.code,
        message: err.message.slice(0, 220),
      });
    }
    const { body } = toPublicError(err, requestId);
    return back(origin, {
      instagram: "error",
      reason: (body as { error?: { code?: string } }).error?.code ?? "instagram_connect_failed",
    });
  }
}
