import { NextResponse } from "next/server";
import { z } from "zod";

import { requireTenant, requireStore } from "@/lib/tenancy";
import { createClient } from "@/lib/supabase/server";
import { toPublicError } from "@/lib/errors";
import { geminiConfigured, GEMINI_IMAGE_MODEL, GEMINI_TEXT_MODEL } from "@/lib/gemini";
import { shopifyOAuthConfigured } from "@/lib/shopify/oauth";
import { instagramStatus, metaOAuthConfigured } from "@/lib/instagram/oauth";
import { getCredentialSummary } from "@/lib/shopify/credentials";

/**
 * GET /api/v1/capabilities
 *
 * Tells the client what this deployment can do *right now*. Everything is a
 * boolean or a non-secret label — no key material, no scopes leak, no upstream
 * payloads. Evaluated per request (never cached) so adding GEMINI_API_KEY and
 * restarting flips the flag with no code change.
 */
export const dynamic = "force-dynamic";

const Query = z.object({ store_id: z.string().uuid().optional() });

export async function GET(req: Request) {
  const requestId = crypto.randomUUID();
  try {
    const tenant = await requireTenant();
    const parsed = Query.safeParse({
      store_id: new URL(req.url).searchParams.get("store_id") ?? undefined,
    });

    // Store context (optional — capabilities still answer before connecting).
    let store: {
      id: string;
      shop_domain: string;
      connection_status: string;
      auth_mode: string | null;
      access_token_expires_at: string | null;
      needs_reconnect: boolean;
    } | null = null;

    try {
      const row = await requireStore(tenant, parsed.success ? parsed.data.store_id : undefined);
      const cred = await getCredentialSummary(row.id);
      const expiringSoon =
        cred?.accessTokenExpiresAt != null &&
        new Date(cred.accessTokenExpiresAt).getTime() - Date.now() < 60 * 60 * 1000;

      store = {
        id: row.id,
        shop_domain: row.shop_domain,
        connection_status: row.connection_status,
        auth_mode: cred?.authMode ?? null,
        access_token_expires_at: cred?.accessTokenExpiresAt ?? null,
        needs_reconnect: row.connection_status !== "connected" || (cred?.authMode === "oauth" && expiringSoon),
      };
    } catch {
      store = null; // no store connected yet — not an error for this endpoint
    }

    // Pending work, so the UI can show "we're on it" without polling everything.
    const supabase = await createClient();
    const { count: pendingPreviews } = await supabase
      .from("product_previews")
      .select("id", { count: "exact", head: true })
      .eq("org_id", tenant.orgId)
      .eq("status", "draft");

    return NextResponse.json(
      {
        data: {
          shopify: {
            // One adapter, one grant. `connected` is only true when a credential
            // actually exists behind the row — never from the status column alone.
            oauth_configured: shopifyOAuthConfigured(),
            configured: shopifyOAuthConfigured(),
            connected: Boolean(store && store.connection_status === "connected" && store.auth_mode),
            needs_reconnect: Boolean(store && (!store.auth_mode || store.connection_status !== "connected")),
            store,
          },
          instagram: await (async () => {
            // Shaped like `shopify` above so the UI draws one row per channel
            // with the same component and the same connect/disconnect contract.
            try {
              const ig = await instagramStatus(tenant.orgId);
              return {
                configured: metaOAuthConfigured(),
                connected: ig.connected,
                username: ig.username,
                connect_url: "/api/instagram/connect?return_to=/agent",
              };
            } catch {
              return { configured: metaOAuthConfigured(), connected: false, username: null };
            }
          })(),
          ai: {
            // The single flag the UI keys off.
            geminiConfigured: geminiConfigured(),
            studio_images_available: geminiConfigured(),
            listing_copy_provider: geminiConfigured() ? "gemini" : "local_template",
            image_model: geminiConfigured() ? GEMINI_IMAGE_MODEL : null,
            text_model: geminiConfigured() ? GEMINI_TEXT_MODEL : null,
            // Never silently substitute fake studio photos for real ones: the
            // placeholder adapter is gone, not merely disabled.
            studio_images_require_key: true,
          },
          work: { pending_previews: pendingPreviews ?? 0 },
        },
        request_id: requestId,
      },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (err) {
    const { status, body } = toPublicError(err, requestId);
    return NextResponse.json(body, { status });
  }
}
