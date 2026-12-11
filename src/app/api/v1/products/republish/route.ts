import { NextResponse } from "next/server";

import { requireTenant } from "@/lib/tenancy";
import { toPublicError } from "@/lib/errors";
import { adminClient } from "@/lib/supabase/admin";
import { getShopifyClient } from "@/lib/shopify";

/**
 * POST /api/v1/products/republish
 *
 * One-time repair. Products created before publication was wired in are
 * ACTIVE but have no sales-channel publication, so they sit in the admin and
 * never reach the storefront. This republishes them to the store's existing
 * Online Store publication — it never creates a product and never touches
 * intentional drafts.
 *
 * Body: { product_ids?: string[] }  — omitted means "every live product here".
 */
export const dynamic = "force-dynamic";
export const maxDuration = 120;

export async function POST(req: Request) {
  const requestId = crypto.randomUUID();
  try {
    const tenant = await requireTenant();
    const body = await req.json().catch(() => ({}));
    const requested: string[] = Array.isArray(body?.product_ids) ? body.product_ids : [];

    const db = adminClient();
    let query = db
      .from("products")
      .select("id, store_id, shopify_product_id, status")
      .eq("org_id", tenant.orgId)
      .not("shopify_product_id", "is", null);
    if (requested.length) query = query.in("id", requested);

    const { data: products } = await query.limit(100);
    const rows = products ?? [];

    // One client per store row.
    const clients = new Map<string, Awaited<ReturnType<typeof getShopifyClient>>>();
    const results: Array<{ product_id: string; shopify_product_id: string; published: boolean; error?: string }> = [];

    for (const row of rows) {
      if (!row.store_id || !row.shopify_product_id) continue;
      try {
        let client = clients.get(row.store_id);
        if (!client) {
          const { data: storeRow } = await db
            .from("stores")
            .select("shop_domain, connection_status")
            .eq("id", row.store_id)
            .eq("org_id", tenant.orgId)
            .maybeSingle();
          if (!storeRow || storeRow.connection_status !== "connected") throw new Error("store_not_connected");
          client = await getShopifyClient({
            storeId: row.store_id,
            orgId: tenant.orgId,
            shopDomain: storeRow.shop_domain as string,
          });
          clients.set(row.store_id, client);
        }

        // Ensure ACTIVE only for products this workspace already treats as live.
        if (row.status === "published") {
          await client.productPublish(row.shopify_product_id as string);
        }
        const published = await client.isPublishedToOnlineStore(row.shopify_product_id as string);
        results.push({ product_id: row.id, shopify_product_id: row.shopify_product_id as string, published });
      } catch (err) {
        results.push({
          product_id: row.id,
          shopify_product_id: row.shopify_product_id as string,
          published: false,
          error: err instanceof Error ? err.message : "republish_failed",
        });
      }
    }

    return NextResponse.json(
      { data: { checked: rows.length, results }, request_id: requestId },
      { headers: { "cache-control": "no-store" } },
    );
  } catch (err) {
    const { status, body } = toPublicError(err, requestId);
    return NextResponse.json(body, { status });
  }
}
