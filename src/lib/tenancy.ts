import "server-only";

import { createClient } from "@/lib/supabase/server";
import { AppError } from "@/lib/errors";

export type Tenant = {
  userId: string;
  email: string | null;
  orgId: string;
  role: "owner" | "admin" | "member";
};

/**
 * Resolve the caller's tenant from their authenticated Supabase session.
 *
 * This is the ONLY sanctioned way to obtain an org_id. A shop domain, org id,
 * or store id supplied by the client is never trusted on a mutation — it must
 * match what this function returns.
 */
export async function requireTenant(): Promise<Tenant> {
  const supabase = await createClient();
  const {
    data: { user },
    error,
  } = await supabase.auth.getUser();

  if (error || !user) throw new AppError("unauthenticated", 401, "Sign in required");

  const { data: membership, error: memErr } = await supabase
    .from("org_members")
    .select("org_id, role")
    .eq("user_id", user.id)
    .order("created_at", { ascending: true })
    .limit(1)
    .maybeSingle();

  if (memErr) throw new AppError("tenant_lookup_failed", 500, memErr.message);
  if (!membership) throw new AppError("no_org", 409, "No workspace yet — create one first");

  return {
    userId: user.id,
    email: user.email ?? null,
    orgId: membership.org_id as string,
    role: membership.role as Tenant["role"],
  };
}

/**
 * Resolve the org's connected store server-side. The caller never passes a shop
 * domain; we look it up from the tenant. If `storeId` is provided by the client
 * it is only used to disambiguate stores *within* the caller's org.
 */
export async function requireStore(tenant: Tenant, storeId?: string | null) {
  const supabase = await createClient();

  let query = supabase
    .from("stores")
    .select("id, org_id, shop_domain, shop_name, shop_currency, connection_status, scopes, last_verified_at, last_error")
    .eq("org_id", tenant.orgId); // tenant scoping is not optional

  if (storeId) query = query.eq("id", storeId);

  const { data, error } = await query
    .order("created_at", { ascending: true })
    .limit(1)
    .maybeSingle();

  if (error) throw new AppError("store_lookup_failed", 500, error.message);
  if (!data) throw new AppError("no_store", 409, "Connect a Shopify store first");

  return data;
}

/** Mutations that change the shop require owner/admin. */
export function assertCanMutate(tenant: Tenant) {
  if (tenant.role !== "owner" && tenant.role !== "admin") {
    throw new AppError("forbidden", 403, "Owner or admin role required for this action");
  }
}
