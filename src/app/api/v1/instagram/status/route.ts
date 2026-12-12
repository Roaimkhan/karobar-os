import { NextResponse } from "next/server";

import { requireTenant } from "@/lib/tenancy";
import { toPublicError } from "@/lib/errors";
import { instagramStatus, metaOAuthConfigured } from "@/lib/instagram/oauth";

/**
 * GET /api/v1/instagram/status
 *
 * What the UI needs to draw the Instagram row next to the Shopify one: whether
 * the app is configured at all (so "not connected" is not blamed on the merchant
 * when the deployment simply has no app id), which account is linked, and the
 * URL that starts the flow.
 */
export const dynamic = "force-dynamic";

export async function GET() {
  const requestId = crypto.randomUUID();
  try {
    const tenant = await requireTenant();
    const status = await instagramStatus(tenant.orgId);

    return NextResponse.json(
      {
        data: {
          configured: metaOAuthConfigured(),
          connected: status.connected,
          username: status.username,
          connect_url: "/api/instagram/connect?return_to=/agent",
        },
        request_id: requestId,
      },
      { headers: { "cache-control": "no-store" } },
    );
  } catch (err) {
    const { status, body } = toPublicError(err, requestId);
    return NextResponse.json(body, { status });
  }
}
