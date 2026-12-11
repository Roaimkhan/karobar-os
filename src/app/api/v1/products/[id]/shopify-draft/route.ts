import { NextResponse } from "next/server";
import { z } from "zod";

import { requireTenant, assertCanMutate } from "@/lib/tenancy";
import { toPublicError, AppError } from "@/lib/errors";
import { createShopifyDraftForProduct } from "@/lib/products/create-shopify-draft";

/**
 * POST /api/v1/products/:id/shopify-draft
 *
 * The explicit "Upload to Shopify" action. It is separated from generation on
 * purpose: the merchant sees the copy and the studio images first, then decides
 * to write to their store. The product is published live to the store and is
 * published here.
 *
 * A store whose credentials need renewing is reported as `shopify_reconnect`,
 * not as a generic failure, so the UI can offer "Reconnect Shopify" next to the
 * button the merchant just pressed without losing the work in front of them.
 */
export const dynamic = "force-dynamic";
export const maxDuration = 120;

export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const requestId = crypto.randomUUID();
  try {
    const tenant = await requireTenant();
    assertCanMutate(tenant);

    const { id } = await ctx.params;
    if (!z.string().uuid().safeParse(id).success) {
      throw new AppError("invalid_product", 422, "Invalid product id");
    }

    const body = await req.json().catch(() => ({}));
    const primaryImageIndex = Number.isInteger(body?.primary_image_index)
      ? Math.max(0, Number(body.primary_image_index))
      : 0;

    const result = await createShopifyDraftForProduct({
      orgId: tenant.orgId,
      userId: tenant.userId,
      productId: id,
      primaryImageIndex,
    });

    return NextResponse.json(
      {
        data: {
          shopify_product_id: result.shopifyProductId,
          admin_url: result.adminUrl,
          status: "ACTIVE",
        },
        request_id: requestId,
      },
      { headers: { "X-Request-Id": requestId } },
    );
  } catch (err) {
    console.error("[shopify-draft]", requestId, err);

    // Renewal is a reconnect problem, not a bug: say so, and keep it distinct so
    // the UI can show the right button next to the one that failed.
    if (
      err instanceof AppError &&
      ["store_disconnected", "invalid_token", "token_refresh_failed", "no_credentials_on_file"].includes(err.code)
    ) {
      return NextResponse.json(
        {
          error: {
            code: "shopify_reconnect",
            message: "Shopify needs you to reconnect the store before this can be uploaded.",
            requestId,
          },
        },
        { status: 409 },
      );
    }

    const { status, body } = toPublicError(err, requestId);
    return NextResponse.json(body, { status });
  }
}
