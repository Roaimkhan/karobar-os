import { NextResponse } from "next/server";
import { z } from "zod";

import { requireTenant, assertCanMutate } from "@/lib/tenancy";
import { toPublicError, AppError } from "@/lib/errors";
import { adminClient } from "@/lib/supabase/admin";
import { withIdempotency } from "@/lib/idempotency";
import { storeCredential } from "@/lib/shopify/credentials";
import { getShopifyClient } from "@/lib/shopify";

/**
 * POST /api/v1/stores/connect
 *
 * The mobile-equivalent of connectStoreAction. Demonstrates the full mutation
 * contract: session-derived tenant, zod validation, idempotency, audit row,
 * encrypted credential at rest, and a verification probe before we claim success.
 *
 * Headers: Idempotency-Key (required), Cookie: sb session.
 */
export const dynamic = "force-dynamic";

const Body = z.object({
  shop_domain: z
    .string()
    .trim()
    .toLowerCase()
    .transform((v) => v.replace(/^https?:\/\//, "").replace(/\/.*$/, ""))
    .refine((v) => /^[a-z0-9][a-z0-9-]*\.myshopify\.com$/.test(v), "Invalid Shopify store handle"),
  access_token: z.string().trim().min(20).max(512).optional(),
});

export async function POST(req: Request) {
  const requestId = crypto.randomUUID();

  try {
    const tenant = await requireTenant();
    assertCanMutate(tenant);

    const raw = await req.json().catch(() => null);
    const parsed = Body.safeParse(raw);
    if (!parsed.success) {
      throw new AppError("invalid_body", 422, parsed.error.issues[0]?.message ?? "Invalid request body");
    }

    const idempotencyKey = req.headers.get("idempotency-key");
    const mode = (process.env.SHOPIFY_MODE ?? "mock").toLowerCase();
    if (mode === "live" && !parsed.data.access_token) {
      throw new AppError("token_required", 422, "access_token is required in live mode");
    }

    const outcome = await withIdempotency({
      key: idempotencyKey,
      orgId: tenant.orgId,
      userId: tenant.userId,
      endpoint: "POST /api/v1/stores/connect",
      payload: { shop_domain: parsed.data.shop_domain }, // token excluded from the hash
      execute: async () => {
        const db = adminClient();

        const { data: claimedElsewhere } = await db
          .from("stores")
          .select("id, org_id")
          .eq("platform", "shopify")
          .eq("shop_domain", parsed.data.shop_domain)
          .maybeSingle();

        if (claimedElsewhere && claimedElsewhere.org_id !== tenant.orgId) {
          throw new AppError("store_claimed", 409, "This store is already connected to another workspace");
        }

        const { data: store, error } = await db
          .from("stores")
          .upsert(
            {
              org_id: tenant.orgId,
              platform: "shopify",
              shop_domain: parsed.data.shop_domain,
              connection_status: "connected",
              scopes: ["read_products", "write_products", "read_inventory", "write_inventory"],
              created_by: tenant.userId,
            },
            { onConflict: "org_id,shop_domain" },
          )
          .select("id, shop_domain")
          .single();

        if (error || !store) throw new AppError("store_save_failed", 500, "Could not save the store connection");

        if (mode === "live" && parsed.data.access_token) {
          await storeCredential({
            storeId: store.id,
            accessToken: parsed.data.access_token,
            authMode: "custom_token",
            scopes: ["read_products", "write_products", "read_inventory", "write_inventory"],
          });
        }

        // Verify before reporting success — never store a token we haven't probed.
        const client = await getShopifyClient({
          storeId: store.id,
          orgId: tenant.orgId,
          shopDomain: store.shop_domain,
        });

        try {
          const shop = await client.getShop();
          await db
            .from("stores")
            .update({
              shop_name: shop.name,
              shop_currency: shop.currencyCode,
              last_verified_at: new Date().toISOString(),
              connection_status: "connected",
              last_error: null,
            })
            .eq("id", store.id)
            .eq("org_id", tenant.orgId);

          await db.from("audit_log").insert({
            org_id: tenant.orgId,
            actor_type: "user",
            actor_id: tenant.userId,
            action: "store.connected",
            entity_type: "store",
            entity_id: store.id,
            after: { shop_domain: store.shop_domain, shop_name: shop.name, mode },
            metadata: { request_id: requestId },
          });

          const body = {
            data: { store_id: store.id, shop_domain: store.shop_domain, shop_name: shop.name, verified: true },
            request_id: requestId,
          };
          return { status: 201, body, value: body };
        } catch (probeErr) {
          await db
            .from("stores")
            .update({ connection_status: "invalid_token", last_error: "verification_failed" })
            .eq("id", store.id)
            .eq("org_id", tenant.orgId);

          throw new AppError(
            "store_verification_failed",
            424,
            "We could not reach that store with these credentials. Check the token and scopes.",
          );
        }
      },
    });

    if (outcome.replayed) {
      return NextResponse.json(outcome.body, {
        status: outcome.status,
        headers: { "Idempotent-Replay": "true", "X-Request-Id": requestId },
      });
    }
    return NextResponse.json(outcome.result, { status: 201, headers: { "X-Request-Id": requestId } });
  } catch (err) {
    const { status, body } = toPublicError(err, requestId);
    return NextResponse.json(body, { status });
  }
}
