import { NextResponse } from "next/server";

import { requireTenant, assertCanMutate } from "@/lib/tenancy";
import { toPublicError, AppError } from "@/lib/errors";
import {
  authorizeUrl,
  createInstagramState,
  metaOAuthConfigured,
  metaRedirectUri,
} from "@/lib/instagram/oauth";

/**
 * GET /api/instagram/connect
 *
 * Starts the Meta OAuth dialog for the seller's Instagram Business/Creator
 * account. The state row is written before the redirect so the callback can
 * trust who started the flow — the callback never takes an org id from the URL.
 *
 * Query: ?return_to=/agent  (must be a site-relative path)
 */
export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const requestId = crypto.randomUUID();
  const url = new URL(req.url);
  const returnTo = url.searchParams.get("return_to") ?? "/agent";

  try {
    const tenant = await requireTenant();
    assertCanMutate(tenant);

    if (!metaOAuthConfigured()) {
      throw new AppError(
        "instagram_not_configured",
        503,
        "Instagram is not configured on this deployment: set INSTA_APP_ID and INSTA_APP_SECRET.",
      );
    }

    const state = await createInstagramState({
      orgId: tenant.orgId,
      userId: tenant.userId,
      returnTo,
    });

    // A plain redirect, never a fetch: Meta answers with a top-level navigation.
    return NextResponse.redirect(authorizeUrl(state));
  } catch (err) {
    // No session: send them to sign in and come straight back here.
    if (err instanceof AppError && err.code === "unauthenticated") {
      return NextResponse.redirect(new URL("/login?next=/api/instagram/connect", url.origin));
    }
    const { status, body } = toPublicError(err, requestId);
    return NextResponse.redirect(
      new URL(`${returnTo}?instagram=error&reason=${encodeURIComponent(
        (body as { error?: { code?: string } }).error?.code ?? `http_${status}`,
      )}`, url.origin),
    );
  }
}
