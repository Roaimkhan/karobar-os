import { NextResponse } from "next/server";
import { z } from "zod";

import { requireTenant, assertCanMutate } from "@/lib/tenancy";
import { toPublicError, AppError } from "@/lib/errors";
import { adminClient } from "@/lib/supabase/admin";
import { withIdempotency } from "@/lib/idempotency";
import { generatePreviewForProduct, signPaths } from "@/lib/previews";
import { geminiConfigured } from "@/lib/gemini";

/**
 * POST /api/v1/products/:id/preview
 *
 * Generates (or reuses) a reviewable preview: listing copy + studio images.
 *
 * Runs inline for the hackathon demo. The same work is also enqueued as a job for
 * the durable path — generation is idempotent on (product, request fingerprint),
 * so a double-click cannot stack revisions.
 *
 * `maxDuration` is raised because copy generation plus studio-image generation
 * cannot fit in the default window. Shots run concurrently and each has its own
 * ceiling, so this is headroom rather than a target.
 */
export const dynamic = "force-dynamic";
export const maxDuration = 300;

const Body = z.object({
  force_regenerate: z.boolean().default(false),
});

export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const requestId = crypto.randomUUID();
  try {
    const tenant = await requireTenant();
    assertCanMutate(tenant);

    const { id } = await ctx.params;
    const parsedProduct = z.string().uuid().safeParse(id);
    if (!parsedProduct.success) throw new AppError("invalid_product", 422, "Invalid product id");

    const parsed = Body.safeParse((await req.json().catch(() => null)) ?? {});
    if (!parsed.success) throw new AppError("invalid_body", 422, "Invalid request body");

    const outcome = await withIdempotency({
      key: req.headers.get("idempotency-key"),
      orgId: tenant.orgId,
      userId: tenant.userId,
      endpoint: `POST /api/v1/products/${id}/preview`,
      payload: parsed.data,
      execute: async () => {
        const db = adminClient();

        // Ownership check before any work is attempted.
        const { data: product } = await db
          .from("products")
          .select("id, org_id, status")
          .eq("id", id)
          .eq("org_id", tenant.orgId)
          .maybeSingle();
        if (!product) throw new AppError("product_not_found", 404, "Product not found in this workspace");

        await db.from("products").update({ status: "generating" }).eq("id", id).eq("org_id", tenant.orgId);

        try {
          const preview = await generatePreviewForProduct({
            orgId: tenant.orgId,
            productId: id,
            createdBy: tenant.userId,
            forceRegenerate: parsed.data.force_regenerate,
          });

          const signed = await signPaths(
            ((await db
              .from("product_previews")
              .select("staged_image_paths")
              .eq("id", preview.previewId)
              .maybeSingle()).data?.staged_image_paths) ?? [],
          );

          const body = {
            data: {
              preview_id: preview.previewId,
              revision_number: preview.revisionNumber,
              payload_hash: preview.payloadHash,
              listing_provider: preview.listingProvider,
              image_status: preview.imageStatus,
              image_provider: preview.imageProvider,
              image_urls: signed.length ? signed : preview.stagedImageUrls,
              image_note: preview.imageNote,
              gemini_configured: geminiConfigured(),
            },
            request_id: requestId,
          };
          return { status: 200, body, value: body };
        } catch (err) {
          await db.from("products").update({ status: "needs_review" }).eq("id", id).eq("org_id", tenant.orgId);

          // A generation failure must never reach the merchant as "Something went
          // wrong". Two things go wrong here in practice: the local fallback
          // template itself rejects thin facts, and a provider call fails in a
          // way nobody typed a code for. Both become an explained, actionable
          // AppError, and the raw detail is persisted on the agent_run.
          if (err instanceof AppError) throw err;

          const message = err instanceof Error ? err.message : String(err);
          const friendly = /schema/i.test(message)
            ? "We could not build a draft from the details supplied. Add a short description and try again."
            : /timeout/i.test(message)
              ? "Generation took too long. Please try again — the second attempt is usually faster."
              : "Draft generation failed before anything was saved. Please try again.";

          await db.from("audit_log").insert({
            org_id: tenant.orgId,
            actor_type: "system",
            actor_id: null,
            action: "preview.failed",
            entity_type: "product",
            entity_id: id,
            metadata: { detail: message.slice(0, 400), request_id: requestId },
          });

          throw new AppError("preview_failed", 502, friendly);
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

/** GET returns the latest preview for review. */
export async function GET(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  const requestId = crypto.randomUUID();
  try {
    const tenant = await requireTenant();
    const { id } = await ctx.params;
    const db = adminClient();

    const { data: preview, error } = await db
      .from("product_previews")
      .select(
        "id, revision_number, payload_hash, listing, listing_provider, listing_model, staged_image_paths, image_status, image_provider, image_note, status, approved_at, created_at",
      )
      .eq("product_id", id)
      .eq("org_id", tenant.orgId)
      .order("revision_number", { ascending: false })
      .limit(1)
      .maybeSingle();

    if (error) throw new AppError("preview_lookup_failed", 500, "Could not load the preview");
    if (!preview) return NextResponse.json({ data: null, request_id: requestId });

    return NextResponse.json({
      data: { ...preview, image_urls: await signPaths(preview.staged_image_paths ?? []) },
      request_id: requestId,
    });
  } catch (err) {
    const { status, body } = toPublicError(err, requestId);
    return NextResponse.json(body, { status });
  }
}
