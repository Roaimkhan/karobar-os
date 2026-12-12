import { NextResponse } from "next/server";

import { requireTenant, assertCanMutate } from "@/lib/tenancy";
import { toPublicError } from "@/lib/errors";
import { disconnectInstagram } from "@/lib/instagram/oauth";

/**
 * POST /api/v1/instagram/disconnect
 *
 * Revokes the local link. The token itself is left in place but marked revoked,
 * and every publish path refuses a non-connected row, so nothing can be posted
 * after this returns. The merchant can also revoke access from Instagram itself;
 * that shows up as a token_invalid failure on the next post.
 */
export const dynamic = "force-dynamic";

export async function POST() {
  const requestId = crypto.randomUUID();
  try {
    const tenant = await requireTenant();
    assertCanMutate(tenant);
    await disconnectInstagram(tenant.orgId, tenant.userId);
    return NextResponse.json(
      { data: { connected: false }, request_id: requestId },
      { headers: { "cache-control": "no-store" } },
    );
  } catch (err) {
    const { status, body } = toPublicError(err, requestId);
    return NextResponse.json(body, { status });
  }
}
