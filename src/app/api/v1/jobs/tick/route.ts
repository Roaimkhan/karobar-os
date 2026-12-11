import { NextResponse } from "next/server";

import { requireTenant } from "@/lib/tenancy";
import { toPublicError } from "@/lib/errors";
import { runJobTick } from "@/lib/worker";
import { constantTimeEqual } from "@/lib/crypto";

/**
 * POST /api/v1/jobs/tick
 *
 * Drains queued work. Two callers:
 *   - a scheduler holding WORKER_SECRET (all orgs, Bearer header)
 *   - an authenticated user's UI (their org only)
 *
 * Scoping matters: an authenticated tick may only touch its own tenant's jobs.
 */
export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  const requestId = crypto.randomUUID();
  try {
    const secret = process.env.WORKER_SECRET;
    const auth = req.headers.get("authorization") ?? "";
    const isScheduler = Boolean(secret && auth.startsWith("Bearer ") && constantTimeEqual(auth.slice(7), secret));

    const result = isScheduler
      ? await runJobTick({ limit: 10 })
      : await runJobTick({ limit: 3, orgId: (await requireTenant()).orgId });

    return NextResponse.json({ data: result, request_id: requestId, scope: isScheduler ? "all" : "org" });
  } catch (err) {
    const { status, body } = toPublicError(err, requestId);
    return NextResponse.json(body, { status });
  }
}
