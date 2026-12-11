import { NextResponse } from "next/server";
import { z } from "zod";

import { requireTenant, requireStore, assertCanMutate } from "@/lib/tenancy";
import { toPublicError, AppError } from "@/lib/errors";
import { ShopifyError } from "@/lib/shopify/types";
import { adminClient } from "@/lib/supabase/admin";
import { withIdempotency } from "@/lib/idempotency";
import { enqueueDraftJob, executeCreateShopifyDraftJob } from "@/lib/shopify-draft";

/**
 * POST /api/v1/products/previews/approve
 *
 * The human gate. The client must echo back BOTH `revision_number` and
 * `payload_hash` that it displayed. If either no longer matches the stored
 * preview, approval is refused — this prevents approving content the merchant
 * never actually saw (e.g. a stale tab after a regenerate).
 *
 * Approving enqueues a durable, idempotent `create_shopify_draft` job. The job is
 * executed inline once (fast demo path) and is safe to re-run: the write log and
 * marker reconciliation guarantee a single Shopify product.
 */
export const dynamic = "force-dynamic";

/**
 * Errors that cannot be fixed by waiting. Recording them as `queued` would leave
 * the merchant watching a spinner that never resolves.
 */
const TERMINAL_DRAFT_CODES = new Set([
  "missing_credentials",
  "credential_unavailable",
  "credential_decrypt_failed",
  "store_disconnected",
  "store_not_found",
  "product_not_found",
  "preview_changed",
  "refresh_unavailable",
  "token_refresh_failed",
  "client_credentials_failed",
]);

const Body = z.object({
  preview_id: z.string().uuid(),
  revision_number: z.number().int().positive(),
  payload_hash: z.string().min(16).max(128),
  /** Explicit second confirmation that a DRAFT (not a live product) is created. */
  confirm_draft_creation: z.literal(true),
});

export async function POST(req: Request) {
  const requestId = crypto.randomUUID();
  try {
    const tenant = await requireTenant();
    assertCanMutate(tenant);
    const store = await requireStore(tenant);

    const parsed = Body.safeParse(await req.json().catch(() => null));
    if (!parsed.success) {
      throw new AppError("invalid_body", 422, parsed.error.issues[0]?.message ?? "Invalid approval request");
    }
    const input = parsed.data;

    const outcome = await withIdempotency({
      key: req.headers.get("idempotency-key"),
      orgId: tenant.orgId,
      userId: tenant.userId,
      endpoint: "POST /api/v1/products/previews/approve",
      payload: {
        preview_id: input.preview_id,
        revision_number: input.revision_number,
        payload_hash: input.payload_hash,
      },
      execute: async () => {
        const db = adminClient();

        const { data: preview } = await db
          .from("product_previews")
          .select("id, org_id, product_id, revision_number, payload_hash, status")
          .eq("id", input.preview_id)
          .eq("org_id", tenant.orgId)
          .maybeSingle();

        if (!preview) throw new AppError("preview_not_found", 404, "Preview not found in this workspace");

        if (preview.payload_hash !== input.payload_hash || preview.revision_number !== input.revision_number) {
          throw new AppError(
            "preview_stale",
            409,
            "This revision changed since you loaded it. Refresh and review the latest version.",
          );
        }
        if (preview.status === "approved") {
          // Idempotent: approving twice returns the same job, not a second draft.
          const { data: existingJob } = await db
            .from("jobs")
            .select("id, status, result")
            .eq("job_type", "create_shopify_draft")
            .eq("dedupe_key", `create_shopify_draft:v1:${preview.id}`)
            .maybeSingle();

          const body = {
            data: {
              preview_id: preview.id,
              already_approved: true,
              job_id: existingJob?.id ?? null,
              job_status: existingJob?.status ?? null,
              shopify: existingJob?.result ?? null,
              // Tell the UI plainly when a prior attempt never produced a product,
              // so "already approved" is not mistaken for "the draft exists".
              execution: existingJob?.status === "succeeded"
                ? { status: "succeeded", shopify: existingJob.result }
                : {
                    status: existingJob?.status === "queued" ? "queued" : "failed",
                    error:
                      existingJob?.status === "queued"
                        ? "A previous attempt is still queued. It will retry on the next worker run."
                        : "This revision was approved earlier but the Shopify draft was not created. Generate a new revision and approve it.",
                  },
            },
            request_id: requestId,
          };
          return { status: 200, body, value: body };
        }
        if (preview.status !== "draft") {
          throw new AppError("preview_not_approvable", 409, "This preview can no longer be approved.");
        }

        // Mark approved, supersede older drafts for the same product.
        await db
          .from("product_previews")
          .update({ status: "approved", approved_by: tenant.userId, approved_at: new Date().toISOString() })
          .eq("id", preview.id)
          .eq("org_id", tenant.orgId);

        await db
          .from("product_previews")
          .update({ status: "superseded" })
          .eq("product_id", preview.product_id)
          .eq("org_id", tenant.orgId)
          .eq("status", "draft")
          .neq("id", preview.id);

        await db
          .from("products")
          .update({ status: "approved", approved_preview_id: preview.id })
          .eq("id", preview.product_id)
          .eq("org_id", tenant.orgId);

        await db.from("audit_log").insert({
          org_id: tenant.orgId,
          actor_type: "user",
          actor_id: tenant.userId,
          action: "preview.approved",
          entity_type: "product_preview",
          entity_id: preview.id,
          after: { revision_number: preview.revision_number, payload_hash: preview.payload_hash },
          metadata: { request_id: requestId },
        });

        // Durable job (also our idempotency anchor for the Shopify write).
        const jobId = await enqueueDraftJob({
          orgId: tenant.orgId,
          storeId: store.id,
          productId: preview.product_id,
          previewId: preview.id,
          revisionNumber: preview.revision_number,
          payloadHash: preview.payload_hash,
          createdBy: tenant.userId,
        });

        // Execute inline so the demo completes in one request.
        //
        // A failure is reported honestly, and the two kinds are distinguished:
        // TRANSIENT (Shopify throttling, a network blip) stays queued for the next
        // worker tick. PERMANENT (no credential, store revoked, preview changed)
        // is marked failed immediately — telling a merchant "queued and will
        // retry" when no retry can ever succeed is how they end up waiting
        // forever on a button that already lost.
        let execution: { status: string; shopify?: unknown; error?: string; terminal?: boolean } = {
          status: "queued",
        };
        try {
          const res = await executeCreateShopifyDraftJob({ jobId });
          execution = {
            status: "succeeded",
            shopify: { product_id: res.shopifyProductId, admin_url: res.adminUrl, reused: res.reused },
          };
        } catch (err) {
          const code = err instanceof AppError ? err.code : "unknown";

          // An UNTYPED error is not evidence that Shopify is busy. Defaulting it
          // to "queued, will retry" is what told a merchant to wait when the real
          // cause was our own rejected mutation — and nothing was ever going to
          // retry it successfully. Only errors that explicitly say they are
          // retryable may be called transient; everything else is reported, and
          // the raw message is kept so it can be diagnosed.
          const isShopifyErr = err instanceof ShopifyError;
          const transient = isShopifyErr && err.retryable;

          const message = err instanceof AppError
            ? err.message
            : isShopifyErr
              ? err.message
              : `Draft creation failed unexpectedly: ${(err as Error)?.message ?? "unknown error"}`;

          // Only an explicitly retryable Shopify error stays queued.
          const terminal = !transient;

          if (terminal) {
            await db.from("audit_log").insert({
              org_id: tenant.orgId,
              actor_type: "system",
              actor_id: null,
              action: "shopify.draft_failed",
              entity_type: "product",
              entity_id: preview.product_id,
              after: { code },
              metadata: { job_id: jobId, preview_id: preview.id, detail: message.slice(0, 400) },
            });

            await db
              .from("jobs")
              .update({
                status: "failed",
                last_error: `${code}: ${message}`.slice(0, 500),
                finished_at: new Date().toISOString(),
              })
              .eq("id", jobId)
              .eq("org_id", tenant.orgId);
          }

          execution = { status: terminal ? "failed" : "queued", error: message, terminal };
        }

        const body = {
          data: {
            preview_id: preview.id,
            revision_number: preview.revision_number,
            job_id: jobId,
            execution,
          },
          request_id: requestId,
        };
        return { status: 200, body, value: body };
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
