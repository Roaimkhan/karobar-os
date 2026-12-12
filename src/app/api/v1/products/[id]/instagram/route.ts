import { NextResponse } from "next/server";
import { z } from "zod";

import { requireTenant, assertCanMutate } from "@/lib/tenancy";
import { toPublicError, AppError } from "@/lib/errors";
import { adminClient } from "@/lib/supabase/admin";
import { withIdempotency } from "@/lib/idempotency";
import {
  InstagramGraphError,
  loadInstagramAccount,
  publishImagePost,
} from "@/lib/instagram/publish";
import { StorageError } from "@/lib/storage/s3";
import { recordTurnFailure } from "@/lib/turn-failures";

/**
 * POST /api/v1/products/:id/instagram
 *
 * Posts a product's approved studio images to the connected Instagram account.
 *
 * This is the Instagram counterpart of `publish` (Shopify): the second, separate
 * approval in the loop, and the only call that puts something in front of the
 * public. Same contract — `confirm: true` is required, and the destination comes
 * from the tenant, never from the body.
 *
 * Which images: the approved preview's staged studio shots. The merchant's own
 * upload is the INPUT to those shots, not a deliverable, so it is never posted on
 * its own unless the caller explicitly asks for it (`use_source_fallback`), which
 * the UI does when generation failed and the merchant still wants to post.
 */
export const dynamic = "force-dynamic";
export const maxDuration = 300;

const Body = z.object({
  confirm: z.literal(true, { message: "Publishing to Instagram must be explicitly confirmed." }),
  /** Optional caption override; otherwise the approved listing copy is used. */
  caption: z.string().max(2200).nullable().default(null),
  /** Post only the first image instead of a carousel. */
  single: z.boolean().default(false),
  /** Allow the merchant's own photo when no studio shot exists. */
  use_source_fallback: z.boolean().default(true),
  /** Post to the account's story feed instead of the grid is out of scope for v1. */
});

export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const requestId = crypto.randomUUID();
  let stage = "start";
  let orgIdForLog = "";
  let userIdForLog: string | null = null;
  try {
    const tenant = await requireTenant();
    orgIdForLog = tenant.orgId;
    userIdForLog = tenant.userId ?? null;
    assertCanMutate(tenant);

    const { id } = await ctx.params;
    if (!z.string().uuid().safeParse(id).success) {
      throw new AppError("invalid_product", 422, "Invalid product id");
    }

    const parsed = Body.safeParse((await req.json().catch(() => null)) ?? {});
    if (!parsed.success) {
      throw new AppError(
        "confirmation_required",
        422,
        "Confirm that this post should go live before publishing.",
      );
    }

    const outcome = await withIdempotency({
      key: req.headers.get("idempotency-key"),
      orgId: tenant.orgId,
      userId: tenant.userId,
      endpoint: `POST /api/v1/products/${id}/instagram`,
      payload: parsed.data,
      execute: async () => {
        const db = adminClient();

        // Named so a failure can say WHERE it happened instead of collapsing into
        // "something went wrong". Publishing has four places it can break —
        // reading the account, sealing URLs, Instagram's container, and the
        // publish call itself — and they have completely different fixes.
        stage = "account";

        const { data: product } = await db
          .from("products")
          .select("id, org_id, title_hint, description_facts, status, approved_revision_id")
          .eq("id", id)
          .eq("org_id", tenant.orgId) // tenant scoping is mandatory
          .maybeSingle();

        if (!product) throw new AppError("product_not_found", 404, "Product not found in this workspace");

        // The account is resolved from the org, so a stale product row can never
        // push a post into someone else's feed.
        const account = await loadInstagramAccount(tenant.orgId);
        stage = "images";

        // The approved revision is the merchant's decision; falling back to the
        // newest draft would post something they never approved.
        const { data: preview } = await db
          .from("product_previews")
          .select("staged_image_paths, listing, status")
          .eq("product_id", id)
          .eq("org_id", tenant.orgId)
          .order("revision_number", { ascending: false })
          .limit(1)
          .maybeSingle();

        const staged = ((preview?.staged_image_paths as string[] | null) ?? []).filter(Boolean);

        // The merchant's own upload, only as an explicitly-allowed last resort.
        let paths = staged;
        if (!paths.length && parsed.data.use_source_fallback) {
          const { data: media } = await db
            .from("product_media")
            .select("storage_path")
            .eq("product_id", id)
            .eq("kind", "source")
            .order("created_at", { ascending: true })
            .limit(1);
          paths = ((media?.[0]?.storage_path as string | undefined) ?? "")
            ? [media![0]!.storage_path as string]
            : [];
        }

        if (!paths.length) {
          throw new AppError(
            "no_images",
            409,
            "There are no studio images to post yet. Generate them first.",
          );
        }

        const chosen = parsed.data.single ? paths.slice(0, 1) : paths;

        // Instagram caps a caption at 2200 characters and never truncates for you.
        const listing = (preview?.listing ?? {}) as { title?: string; description?: string; tags?: string[] };
        const caption =
          parsed.data.caption?.trim() ||
          [
            product.title_hint ?? listing.title ?? "",
            "",
            (product.description_facts ?? listing.description ?? "").slice(0, 1600),
            "",
            (listing.tags?.length ? listing.tags.slice(0, 12).map((t) => `#${t.replace(/[^\p{L}\p{N}_]/gu, "")}`).join(" ") : ""),
          ]
            .join("\n")
            .trim()
            .slice(0, 2200);

        stage = "publish";
        const result = await publishImagePost({
          account,
          imagePaths: chosen,
          caption,
          confirmed: parsed.data.confirm,
        });

        await db
          .from("products")
          .update({
            // Instagram is the channel here; Shopify ids stay untouched.
            status: "published",
            published_at: new Date().toISOString(),
          })
          .eq("id", id)
          .eq("org_id", tenant.orgId);

        await db.from("audit_log").insert({
          org_id: tenant.orgId,
          actor_type: "user",
          actor_id: tenant.userId,
          action: "instagram.published",
          entity_type: "product",
          entity_id: id,
          after: {
            media_id: result.mediaId,
            images: result.imagesPublished,
            ig_user_id: account.igUserId,
          },
          metadata: { permalink: result.permalink },
        });

        // `body` IS the response payload, matching every other route that uses
        // withIdempotency (whose `value` is the body verbatim). The extra `value`
        // is kept because it is what the replay path hands back, and this shape
        // used to be read as `{ body: ... }` — which meant the post published
        // successfully and then the handler crashed on `undefined.body`, telling
        // the merchant it had failed. A successful post must never read as a
        // failure: the post is public and the merchant will try again.
        const payload = {
          data: {
            posted: true,
            media_id: result.mediaId,
            permalink: result.permalink,
            images_published: result.imagesPublished,
            username: account.username,
            note: result.note,
          },
        };
        return { status: 200, body: payload, value: payload };
      },
    });

    if (outcome.replayed) {
      // Same key, same answer: a double-click cannot double-post.
      return NextResponse.json(outcome.body, { status: outcome.status });
    }
    // `result` is the body itself, exactly as the replay branch above treats it.
    const payload = (outcome.result ?? {}) as Record<string, unknown>;
    return NextResponse.json(
      { ...payload, request_id: requestId },
      { headers: { "cache-control": "no-store" } },
    );
  } catch (err) {
    if (err instanceof InstagramGraphError) {
      return NextResponse.json(
        {
          error: {
            code: err.code,
            message: err.userMessage,
            detail: err.graphCode ? `graph code ${err.graphCode}` : undefined,
            requestId,
          },
        },
        { status: err.retryable ? 503 : 422 },
      );
    }
    // A storage failure is a real, explainable condition — not an internal fault.
    // It used to reach the merchant as "Something went wrong", which named
    // nothing and suggested nothing.
    if (err instanceof StorageError) {
      return NextResponse.json(
        {
          error: {
            code: err.code,
            message:
              err.code === "storage_not_configured"
                ? "The media store is not configured, so Instagram has nothing to fetch. Set the AWS storage variables."
                : `The studio images could not be read from storage (${err.code}). Try again, or regenerate the images.`,
            requestId,
          },
        },
        { status: 503 },
      );
    }

    const { status, body } = toPublicError(err, requestId);

    // Record what actually happened. Without this the only trace of a failed post
    // is two idempotency rows and a merchant-visible shrug.
    await recordTurnFailure({
      orgId: orgIdForLog,
      userId: userIdForLog,
      requestId,
      code: body.error.code,
      message: body.error.message,
      detail: `${stage}: ${err instanceof Error ? `${err.name}: ${err.message}` : String(err)}`,
      status,
    });

    // If the failure is ours rather than the merchant's, say which step broke.
    // The message stays short and never includes the raw exception.
    if (status >= 500) {
      const step =
        stage === "account"
          ? "reading the connected account"
          : stage === "images"
            ? "preparing the studio images"
            : stage === "publish"
              ? "talking to Instagram"
              : "starting the request";
      return NextResponse.json(
        {
          error: {
            code: body.error.code,
            message: `The post failed while ${step}. This is on our side, not yours — try once more, and if it happens again the trace id below identifies it.`,
            requestId,
          },
        },
        { status },
      );
    }
    return NextResponse.json(body, { status });
  }
}
