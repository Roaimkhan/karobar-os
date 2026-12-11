"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";

import { createClient } from "@/lib/supabase/server";
import { adminClient } from "@/lib/supabase/admin";
import { requireTenant, assertCanMutate } from "@/lib/tenancy";

/**
 * Server actions. Every mutation:
 *   1. resolves the tenant from the session (never from form input),
 *   2. validates input with zod,
 *   3. writes an audit row,
 *   4. revalidates the affected path.
 */

export type ActionState = { error?: string; ok?: string } | null;

// ---------------------------------------------------------------------------
// Sign out
// ---------------------------------------------------------------------------
export async function signOutAction() {
  const supabase = await createClient();
  await supabase.auth.signOut();
  redirect("/login");
}

// ---------------------------------------------------------------------------
// Create workspace (org) + first membership, atomically in SQL
// ---------------------------------------------------------------------------
const CreateOrgInput = z.object({
  name: z.string().trim().min(2, "Workspace name is too short").max(120),
  slug: z
    .string()
    .trim()
    .toLowerCase()
    .regex(/^[a-z0-9]([a-z0-9-]{1,38})[a-z0-9]$/, "Use 3-40 lowercase letters, numbers and dashes"),
});

export async function createOrgAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const parsed = CreateOrgInput.safeParse({
    name: formData.get("name"),
    slug: formData.get("slug"),
  });
  if (!parsed.success) {
    return { error: parsed.error.issues[0]?.message ?? "Invalid workspace details" };
  }

  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return { error: "Your session expired. Please sign in again." };

  // RPC is SECURITY DEFINER and derives the user from auth.uid(), so the caller
  // cannot create a workspace owned by someone else.
  const { error } = await supabase.rpc("create_org_with_owner", {
    p_name: parsed.data.name,
    p_slug: parsed.data.slug,
  });

  if (error) {
    if (error.code === "23505") return { error: "That workspace handle is already taken." };
    return { error: "Could not create the workspace. Please try again." };
  }

  revalidatePath("/dashboard");
  redirect("/dashboard");
}

// ---------------------------------------------------------------------------
// Disconnect
// ---------------------------------------------------------------------------
export async function disconnectStoreAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const tenant = await requireTenant().catch(() => null);
  if (!tenant) return { error: "Your session expired. Please sign in again." };
  assertCanMutate(tenant);

  const storeId = z.string().uuid().safeParse(formData.get("storeId"));
  if (!storeId.success) return { error: "Invalid store" };

  const db = adminClient();

  // Scoping by org_id means a guessed store id from another tenant is a no-op.
  const { error } = await db
    .from("stores")
    .update({ connection_status: "revoked" })
    .eq("id", storeId.data)
    .eq("org_id", tenant.orgId);

  if (error) return { error: "Could not disconnect the store." };

  await db.from("audit_log").insert({
    org_id: tenant.orgId,
    actor_type: "user",
    actor_id: tenant.userId,
    action: "store.disconnected",
    entity_type: "store",
    entity_id: storeId.data,
    metadata: { auth: "session" },
  });

  revalidatePath("/dashboard");
  return { ok: "Store disconnected." };
}
