"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";

import { createClient } from "@/lib/supabase/server";
import { adminClient } from "@/lib/supabase/admin";
import { mintClientCredentialsToken, storeCredential } from "@/lib/shopify/credentials";
import { requireTenant, assertCanMutate } from "@/lib/tenancy";
import { AppError } from "@/lib/errors";
import { DEFAULT_SCOPES } from "@/lib/shopify/oauth";

/**
 * Server actions. Every mutation:
 *   1. resolves the tenant from the session (never from form input),
 *   2. validates input with zod,
 *   3. writes an audit row,
 *   4. revalidates the affected path.
 */

export type ActionState = { error?: string; ok?: string } | null;

// Accepts a bare handle or the full admin URL; the callback UI promises both.
const SHOP_DOMAIN = /^([a-z0-9][a-z0-9-]*\.myshopify\.com|[a-z0-9][a-z0-9-]*)$/;

function toShopDomain(raw: string): string {
  const v = raw.trim().toLowerCase();
  return v.endsWith(".myshopify.com") ? v : `${v}.myshopify.com`;
}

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
// Connect a Shopify store
//
// SECURITY: this is the ONE place a shop domain enters the system. It is
// validated against the myshopify.com pattern and bound to the caller's org by
// an authenticated session. Afterwards, no endpoint ever accepts a shop domain
// again — everything resolves through tenancy.requireStore().
// ---------------------------------------------------------------------------
const ConnectStoreInput = z.object({
  shopDomain: z
    .string()
    .trim()
    .toLowerCase()
    .transform((v) => v.replace(/^https?:\/\//, "").replace(/\/.*$/, ""))
    .refine((v) => SHOP_DOMAIN.test(v), "Enter your store handle, e.g. my-shop.myshopify.com"),
  accessToken: z.string().trim().optional(),
});

export async function connectStoreAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const tenant = await requireTenant().catch(() => null);
  if (!tenant) return { error: "Your session expired. Please sign in again." };
  if (tenant.role !== "owner" && tenant.role !== "admin") {
    return { error: "Only workspace owners and admins can connect a store." };
  }

  const parsed = ConnectStoreInput.safeParse({
    shopDomain: formData.get("shopDomain"),
    accessToken: formData.get("accessToken") || undefined,
  });
  if (!parsed.success) {
    return { error: parsed.error.issues[0]?.message ?? "Invalid store details" };
  }

  const shopDomain = toShopDomain(parsed.data.shopDomain);
  const { accessToken } = parsed.data;
  const mode = (process.env.SHOPIFY_MODE ?? "mock").toLowerCase();

  // The token-paste flow is gone; in live mode access comes from a grant
  // (client credentials, or OAuth when this deployment is a Partner-org app).
  // Only an explicitly supplied token is still honoured.
  if (mode === "live" && accessToken === undefined) {
    const grant = (process.env.SHOPIFY_GRANT ?? "").trim().toLowerCase();
    const direct = grant === "client_credentials" || grant === "direct";
    if (!direct) {
      return { error: "This deployment connects through the Shopify popup, not this form." };
    }
  }
  if (accessToken && accessToken.length < 20) {
    return { error: "That token looks too short to be a Shopify Admin API token." };
  }

  const db = adminClient();

  // A shop can only ever belong to one workspace.
  const { data: conflict } = await db
    .from("stores")
    .select("id, org_id")
    .eq("platform", "shopify")
    .eq("shop_domain", shopDomain)
    .maybeSingle();

  if (conflict && conflict.org_id !== tenant.orgId) {
    return { error: "This store is already connected to another workspace." };
  }

  const { data: store, error: upsertErr } = await db
    .from("stores")
    .upsert(
      {
        org_id: tenant.orgId,
        platform: "shopify",
        shop_domain: shopDomain,
        connection_status: "connected",
        scopes: [...DEFAULT_SCOPES],
        created_by: tenant.userId,
      },
      { onConflict: "org_id,shop_domain" },
    )
    .select("id")
    .single();

  if (upsertErr || !store) {
    return { error: "Could not save the store connection." };
  }

  let scopes: string[] = DEFAULT_SCOPES;
  let authMode: "client_credentials" | "custom_token" | "untokenized" = "untokenized";

  // In mock mode there is no real token; we record that explicitly rather than
  // fabricating a credential row.
  if (mode === "live" && accessToken) {
    try {
      await storeCredential({
        storeId: store.id as string,
        accessToken,
        authMode: "custom_token",
        scopes: ["read_products", "write_products", "read_inventory", "write_inventory"],
      });
      authMode = "custom_token";
    } catch (err) {
      if (err instanceof AppError) return { error: err.message };
      return { error: "Could not secure the store credentials." };
    }
  } else if (mode === "live") {
    // Dev Dashboard apps that live in the store's OWN organization use the client
    // credentials grant: no authorize URL, no callback. Proving it works now — by
    // minting a token and reading the shop back — is the difference between
    // "saved a handle" and "actually connected".
    try {
      const minted = await mintClientCredentialsToken(shopDomain);
      await storeCredential({
        storeId: store.id as string,
        accessToken: minted.accessToken,
        authMode: "client_credentials",
        scopes: minted.scopes.length ? minted.scopes : [...DEFAULT_SCOPES],
        accessTokenExpiresAt: minted.accessTokenExpiresAt,
      });
      scopes = minted.scopes.length ? minted.scopes : [...DEFAULT_SCOPES];
      authMode = "client_credentials";
    } catch (err) {
      // Roll the store row back so the workspace is not left claiming a
      // connection that has no credentials behind it.
      await db.from("stores").delete().eq("id", store.id).eq("org_id", tenant.orgId);

      if (err instanceof AppError) {
        return {
          error:
            err.code === "client_credentials_failed"
              ? "Shopify refused the app credentials for that store. The app must be created in the same organization as the store."
              : err.message,
        };
      }
      return { error: "Could not reach Shopify to verify the connection." };
    }
  }

  await db.from("audit_log").insert({
    org_id: tenant.orgId,
    actor_type: "user",
    actor_id: tenant.userId,
    action: "store.connected",
    entity_type: "store",
    entity_id: store.id,
    after: { shop_domain: shopDomain, mode, auth_mode: authMode },
    metadata: { auth: "session" },
  });

  revalidatePath("/dashboard");
  return { ok: `Connected ${shopDomain}.` };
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
