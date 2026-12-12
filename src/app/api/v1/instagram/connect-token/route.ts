import { NextResponse } from "next/server";
import { z } from "zod";

import { requireTenant, assertCanMutate } from "@/lib/tenancy";
import { toPublicError, AppError } from "@/lib/errors";
import {
  instagramLoginMode,
  instagramScopes,
  resolveInstagramAccount,
  saveInstagramAccount,
  type ConnectedInstagramAccount,
} from "@/lib/instagram/oauth";

/**
 * POST /api/v1/instagram/connect-token
 *
 * Connects an account from an access token instead of the OAuth round trip.
 *
 * Why this exists: OAuth has three external failure points that are invisible
 * from our side — a redirect URI that Meta has not registered, an app still in
 * Development mode, and a tester invite nobody accepted. Each one fails on
 * instagram.com and never reaches our callback, so the app cannot even say what
 * went wrong. Meta's own dashboard generates a long-lived token for an account
 * you own ("Generate token" under API setup), and that token needs no redirect,
 * no tester role and no consent screen.
 *
 * The token is treated exactly like an OAuth one: verified against the Graph
 * host first, then sealed with AES-256-GCM and stored. It is never echoed back
 * and never logged. This is the escape hatch, not the product flow.
 */
export const dynamic = "force-dynamic";

const Body = z.object({
  /** A long-lived Instagram user token (IGAA...) or a page token. */
  access_token: z.string().trim().min(20).max(2000),
  /** Required in production to make it a deliberate action, not a mis-post. */
  confirm: z.literal(true, { message: "Confirm that this token should be connected." }),
});

export async function POST(req: Request) {
  const requestId = crypto.randomUUID();
  try {
    const tenant = await requireTenant();
    assertCanMutate(tenant);

    const parsed = Body.safeParse((await req.json().catch(() => null)) ?? {});
    if (!parsed.success) {
      throw new AppError(
        "invalid_body",
        422,
        parsed.error.issues[0]?.message ?? "Send { access_token, confirm: true }.",
      );
    }

    const mode = instagramLoginMode();
    const token = parsed.data.access_token;

    // Unified Login tokens are system-user tokens: /me is the system user and
    // the Instagram id comes from the assigned-accounts list. Reuse the real
    // resolver so the manual path and the OAuth path cannot disagree.
    if (mode === "unified") {
      const account = await resolveInstagramAccount(token, instagramScopes(mode));
      const saved = await saveInstagramAccount({
        orgId: tenant.orgId,
        userId: tenant.userId,
        account,
        tokenExpiresAt: null,
      });
      return NextResponse.json(
        {
          data: {
            connected: true,
            username: saved.username,
            ig_user_id: saved.igUserId,
            login_mode: mode,
          },
          request_id: requestId,
        },
        { headers: { "cache-control": "no-store" } },
      );
    }

    // Verify before storing: a token that cannot read /me is useless, and
    // discovering that at publish time would waste the merchant's run.
    const host = mode === "instagram" ? "https://graph.instagram.com" : "https://graph.facebook.com";
    const fields = mode === "instagram" ? "user_id,username,account_type,id" : "id,name";

    let res: Response;
    try {
      res = await fetch(
        `${host}/v21.0/me?fields=${fields}&access_token=${encodeURIComponent(token)}`,
        { cache: "no-store", signal: AbortSignal.timeout(20_000) },
      );
    } catch {
      throw new AppError("instagram_unreachable", 502, "Could not reach Instagram to verify that token.");
    }

    const me = (await res.json().catch(() => null)) as
      | {
          id?: string;
          user_id?: string;
          username?: string;
          account_type?: string;
          error?: { message?: string; code?: number };
        }
      | null;

    if (!res.ok || (!me?.id && !me?.user_id)) {
      // Meta's own words are the most useful explanation here.
      throw new AppError(
        "invalid_token",
        422,
        `Instagram rejected that token${me?.error?.message ? `: ${me.error.message.slice(0, 180)}` : "."}`,
      );
    }

    const account: ConnectedInstagramAccount = {
      igUserId: String(me.user_id ?? me.id),
      username: me.username ?? null,
      accountType: me.account_type ?? null,
      pageId: null,
      pageName: null,
      token,
      // A dashboard-generated token is long-lived and carries no expiry we can
      // read from /me; the reconnect path covers it when it eventually dies.
      expiresAt: null,
      scopes: instagramScopes(),
    };

    const saved = await saveInstagramAccount({
      orgId: tenant.orgId,
      userId: tenant.userId,
      account,
      tokenExpiresAt: null,
    });

    return NextResponse.json(
      {
        data: {
          connected: true,
          username: saved.username,
          ig_user_id: saved.igUserId,
          login_mode: mode,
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
