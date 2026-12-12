import { NextResponse } from "next/server";
import { z } from "zod";

import { requireTenant, assertCanMutate } from "@/lib/tenancy";
import { toPublicError, AppError } from "@/lib/errors";
import { adminClient } from "@/lib/supabase/admin";
import { withIdempotency } from "@/lib/idempotency";
import { enqueuePublishJob, executePublishProductJob } from "@/lib/shopify-publish";
import { ShopifyError } from "@/lib/shopify/types";

/**
 * POST /api/v1/products/:id/publish
 *
 * Publishes an already-created Shopify DRAFT so customers can see and buy it.
 *
 * This is the second, separate approval in the loop. Two things are deliberately
 * required beyond a plain POST:
 *
 *   `confirm_publish: true`
 *      A literal acknowledgement that the product goes live. Publishing is the
 *      one action here with an external, customer-visible consequence, so it
 *      cannot be reached by a mis-click or a stray retry.
 *
 *   The store is resolved from the tenant
 *      Never from the body. The product's own store binding is checked against
 *      the authenticated org before anything is written to Shopify.
 */
export const dynamic = "force-dynamic";
export const maxDuration = 60;

const Body = z.object({
  confirm_publish: z.literal(true, {
    message: "Publishing must be explicitly confirmed.",
  }),
});

export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const requestId = crypto.randomUUID();
  try {
    const tenant = await requireTenant();
    assertCanMutate(tenant);

    const { id } = await ctx.params;
    const parsedId = z.string().uuid().safeParse(id);
    if (!parsedId.success) throw new AppError("invalid_product", 422, "Invalid product id");

    const parsed = Body.safeParse((await req.json().catch(() => null)) ?? {});
    if (!parsed.success) {
      throw new AppError(
        "confirmation_required",
        422,
        "Confirm that this product should go live before publishing.",
      );
    }

    const outcome = await withIdempotency({
      key: req.headers.get("idempotency-key"),
      orgId: tenant.orgId,
      userId: tenant.userId,
      endpoint: `POST /api/v1/products/${id}/publish`,
      payload: parsed.data,
      execute: async () => {
        const db = adminClient();

        const { data: product } = await db
          .from("products")
          .select("id, org_id, store_id, status, shopify_product_id, approved_revision_id, published_at")
          .eq("id", id)
          .eq("org_id", tenant.orgId)
          .maybeSingle();

        if (!product) throw new AppError("product_not_found", 404, "Product not found in this workspace");

        if (!product.shopify_product_id) {
          throw new AppError(
            "no_shopify_draft",
            409,
            "This product has no Shopify draft yet. Approve a revision to create one first.",
          );
        }

        // Already live: report success rather than writing twice. Publishing is
        // idempotent on Shopify's side, but re-running would still add noise to
        // the write log and the audit trail.
        if (product.status === "published" || product.published_at) {
          const body = {
            data: {
              already_published: true,
              shopify_product_id: product.shopify_product_id,
              execution: {
                status: "succeeded",
                shopify: {
                  product_id: product.shopify_product_id,
                  admin_url: null,
                  online_store_url: null,
                  storefront_locked: null,
                  unlock_url: null,
                  reused: true,
                },
              },
            },
            request_id: requestId,
          };
          return { status: 200, body, value: body };
        }

        // A store is optional on the product row now (Instagram-only sellers).
        // Shopify publishing obviously is not, so refuse with a message that
        // names the real missing thing rather than crashing on a null id.
        if (!product.store_id) {
          throw new AppError(
            "no_store",
            409,
            "This product is not linked to a Shopify store. Connect a store, or post it to Instagram instead.",
          );
        }

        const jobId = await enqueuePublishJob({
          orgId: tenant.orgId,
          storeId: product.store_id,
          productId: product.id,
          shopifyProductId: product.shopify_product_id,
          revisionId: product.approved_revision_id ?? null,
          createdBy: tenant.userId,
        });

        // Execute inline so the demo completes in one request, same as the draft.
        try {
          const res = await executePublishProductJob({ jobId });
          const body = {
            data: {
              job_id: jobId,
              execution: {
                status: "succeeded",
                shopify: {
                  product_id: res.shopifyProductId,
                  admin_url: res.adminUrl,
                  online_store_url: res.onlineStoreUrl,
                  storefront_locked: res.storefrontLocked,
                  unlock_url: res.unlockUrl,
                  reused: res.reused,
                },
              },
            },
            request_id: requestId,
          };
          return { status: 200, body, value: body };
        } catch (err) {
          // Only an explicitly retryable Shopify error stays queued. Anything else
          // is reported with its real reason and marked failed — never dressed up
          // as "busy, will retry" when no retry can succeed.
          const isShopifyErr = err instanceof ShopifyError;
          const transient = isShopifyErr && err.retryable;
          const message =
            err instanceof AppError
              ? err.message
              : err instanceof Error
                ? err.message
                : "Publishing failed.";

          const body = {
            data: {
              job_id: jobId,
              execution: {
                status: transient ? "queued" : "failed",
                error: message,
              },
            },
            request_id: requestId,
          };
          return { status: 200, body, value: body };
        }
      },
    });

    if (outcome.replayed) {
      return NextResponse.json(outcome.body, { status: outcome.status, headers: { "Idempotent-Replay": "true" } });
    }
    return NextResponse.json(outcome.result, { status: 200, headers: { "X-Request-Id": requestId } });
  } catch (err) {
    const { status, body } = toPublicError(err, requestId);
    return NextResponse.json(body, { status });
  }
}
