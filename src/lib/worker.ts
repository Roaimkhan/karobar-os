import "server-only";

import { adminClient } from "@/lib/supabase/admin";
import { AppError } from "@/lib/errors";
import { ShopifyError } from "@/lib/shopify/types";
import { executeCreateShopifyDraftJob } from "@/lib/shopify-draft";
import { generatePreviewForProduct } from "@/lib/previews";

/**
 * Job runner. Deliberately simple: claim → execute → mark. Every handler must
 * be idempotent on its own, so a crash between "did the work" and "recorded it"
 * is survivable and a re-run cannot duplicate a Shopify product.
 *
 * Invoked by POST /api/v1/jobs/tick (cron) and by the same code path the UI can
 * trigger after an approval, so the demo never depends on a scheduler existing.
 */

export type TickResult = {
  claimed: number;
  succeeded: number;
  failed: number;
  jobs: Array<{ id: string; type: string; status: string; error?: string }>;
};

export async function runJobTick(params: { limit?: number; orgId?: string | null } = {}): Promise<TickResult> {
  const db = adminClient();
  const workerId = `worker-${crypto.randomUUID().slice(0, 8)}`;

  const { data: claimed, error } = await db.rpc("claim_jobs", {
    p_worker: workerId,
    p_limit: params.limit ?? 5,
  });

  if (error) throw new AppError("job_claim_failed", 500, "Could not claim jobs");

  const jobs = (claimed ?? []) as Array<{
    id: string;
    job_type: string;
    payload: unknown;
    attempts: number;
    max_attempts: number;
    org_id: string;
  }>;

  const result: TickResult = { claimed: jobs.length, succeeded: 0, failed: 0, jobs: [] };

  for (const job of jobs) {
    // Org-scoped ticks (UI-triggered) only run their own tenant's work.
    if (params.orgId && job.org_id !== params.orgId) continue;

    try {
      await executeJob(job);
      result.succeeded += 1;
      result.jobs.push({ id: job.id, type: job.job_type, status: "succeeded" });
    } catch (err) {
      const retryable =
        (err instanceof ShopifyError && err.retryable) ||
        (err instanceof AppError && (err.status === 503 || err.status === 429));

      const exhausted = job.attempts >= job.max_attempts;
      const nextStatus = retryable && !exhausted ? "queued" : exhausted ? "dead_lettered" : "failed";

      const message =
        err instanceof AppError ? err.message : err instanceof ShopifyError ? err.userMessage : "Job failed";

      await db
        .from("jobs")
        .update({
          status: nextStatus,
          last_error: message.slice(0, 500),
          // Exponential backoff for retryable failures.
          run_after: new Date(Date.now() + Math.min(300, 2 ** job.attempts) * 1000).toISOString(),
          finished_at: nextStatus === "queued" ? null : new Date().toISOString(),
          locked_by: null,
          locked_until: null,
        })
        .eq("id", job.id);

      result.failed += 1;
      result.jobs.push({ id: job.id, type: job.job_type, status: nextStatus, error: message });
    }
  }

  return result;
}

async function executeJob(job: { id: string; job_type: string; payload: unknown; org_id: string }) {
  const payload = (job.payload ?? {}) as Record<string, unknown>;

  switch (job.job_type) {
    case "create_shopify_draft":
      await executeCreateShopifyDraftJob({ jobId: job.id });
      return;

    case "generate_product_preview": {
      const productId = String(payload.productId ?? "");
      const createdBy = String(payload.createdBy ?? "");
      if (!productId) throw new AppError("invalid_job_payload", 422, "Missing productId");
      await generatePreviewForProduct({
        orgId: job.org_id,
        productId,
        createdBy,
        forceRegenerate: Boolean(payload.forceRegenerate),
      });
      return;
    }

    default:
      // Unknown job types are marked failed rather than retried forever.
      throw new AppError("unknown_job_type", 422, `No handler for ${job.job_type}`);
  }
}
