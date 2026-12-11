import { NextResponse } from "next/server";
import { z } from "zod";

import { requireTenant, assertCanMutate } from "@/lib/tenancy";
import { toPublicError, AppError } from "@/lib/errors";
import { adminClient } from "@/lib/supabase/admin";

/**
 * POST /api/v1/stores/disconnect
 *
 * The agent header's Disconnect button. It does the same thing the dashboard's
 * server action does — mark the store revoked, scoped by org_id — but answers in
 * JSON so the surface can report the outcome immediately instead of waiting on a
 * server-action round trip and a revalidate.
 *
 * Body: { store_id }
 */
export const dynamic = "force-dynamic";

const Body = z.object({ store_id: z.string().uuid() });

export async function POST(req: Request) {
  const requestId = crypto.randomUUID();
  try {
    const tenant = await requireTenant();
    assertCanMutate(tenant);

    const parsed = Body.safeParse(await req.json().catch(() => null));
    if (!parsed.success) throw new AppError("invalid_body", 400, "A valid store id is required.");

    const db = adminClient();
    const { data, error } = await db
      .from("stores")
      .update({ connection_status: "revoked", updated_at: new Date().toISOString() })
      .eq("id", parsed.data.store_id)
      .eq("org_id", tenant.orgId) // a guessed id from another tenant is a no-op
      .select("id, shop_domain")
      .maybeSingle();

    if (error) throw new AppError("disconnect_failed", 500, "Could not disconnect the store.");

    await db.from("audit_log").insert({
      org_id: tenant.orgId,
      actor_type: "user",
      actor_id: tenant.userId,
      action: "store.disconnected",
      entity_type: "store",
      entity_id: parsed.data.store_id,
      metadata: { auth: "session", surface: "agent" },
    });

    return NextResponse.json(
      { data: { store_id: parsed.data.store_id, shop_domain: data?.shop_domain ?? null }, request_id: requestId },
      { headers: { "cache-control": "no-store" } },
    );
  } catch (err) {
    const { status, body } = toPublicError(err, requestId);
    return NextResponse.json(body, { status });
  }
}
