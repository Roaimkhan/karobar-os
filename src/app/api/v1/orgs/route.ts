import { NextResponse } from "next/server";
import { requireTenant } from "@/lib/tenancy";
import { createClient } from "@/lib/supabase/server";
import { toPublicError } from "@/lib/errors";

/**
 * Tenant summary. This is the canonical example of the mobile-facing API shape:
 * the client never sends an org id — the session decides it.
 */
export const dynamic = "force-dynamic";

export async function GET() {
  const requestId = crypto.randomUUID();
  try {
    const tenant = await requireTenant();
    const supabase = await createClient();

    const [{ data: org }, { data: stores }] = await Promise.all([
      supabase.from("orgs").select("id, name, slug, currency, country_code").eq("id", tenant.orgId).maybeSingle(),
      supabase
        .from("stores")
        .select("id, shop_domain, shop_name, connection_status, last_verified_at")
        .eq("org_id", tenant.orgId),
    ]);

    return NextResponse.json({
      data: {
        org,
        role: tenant.role,
        stores: stores ?? [],
        capabilities: {
          // Explicit so clients can render the right affordances.
          can_create_listings: Boolean(stores?.length),
          can_publish: false, // publish always requires a separate approval
        },
      },
      request_id: requestId,
    });
  } catch (err) {
    const { status, body } = toPublicError(err, requestId);
    return NextResponse.json(body, { status });
  }
}
