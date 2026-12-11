import "../agent.css";
import "../agent-reset.css";

import Link from "next/link";
import { requireTenant, requireStore } from "@/lib/tenancy";
import { AppError } from "@/lib/errors";
import { adminClient } from "@/lib/supabase/admin";
import { shopifyConnectConfig } from "@/lib/shopify/connect-config";
import AgentSurface from "./agent-surface";
import { StatusProvider } from "@/components/status-bar";

/**
 * /agent — the voice-first agent surface.
 *
 * Full-bleed: it renders outside the warm app shell so the dark theme is not
 * boxed inside the parchment layout. Only the agent surface uses Tailwind; the
 * reset and utilities are scoped to `.agent-scope` so nothing here can restyle
 * the dashboard.
 *
 * Everything the merchant sees as state comes from the database, not from local
 * demo state: whether a store is really connected, and the newest product they
 * were working on.
 */
export const dynamic = "force-dynamic";

export default async function AgentPage() {
  let storeConnected = false;
  /**
   * A store that was connected but whose credentials need renewing is NOT the
   * same as "no store". Treating them the same hid the entire prompt bar behind
   * a "Connect Your Shopify Store" button for a merchant who had already
   * connected, which is a dead end: there is nothing for them to fix here.
   */
  let storeNeedsRenewal = false;
  let storeId: string | null = null;
  let defaultShop: string | null = null;
  let tenantLabel = "Workspace";
  let latestPhotoName: string | null = null;

  try {
    const tenant = await requireTenant();
    tenantLabel = tenant.email ?? tenantLabel;

    try {
      const store = await requireStore(tenant);
      storeConnected = store.connection_status === "connected";
      storeId = store.id;
      defaultShop = store.shop_domain ?? null;
      storeNeedsRenewal = !storeConnected;
    } catch (err) {
      if (!(err instanceof AppError && err.code === "no_store")) throw err;
    }

    // Name of the most recent uploaded photo, so the surface can reflect real work
    // instead of a hardcoded demo filename.
    const { data: media } = await adminClient()
      .from("product_media")
      .select("storage_path")
      .eq("org_id", tenant.orgId)
      .eq("kind", "source")
      .order("created_at", { ascending: false })
      .limit(1)
      .maybeSingle();

    if (media?.storage_path) {
      latestPhotoName = media.storage_path.split("/").pop() ?? null;
    }
  } catch (err) {
    if (err instanceof AppError && err.code === "unauthenticated") {
      return (
        <main className="flex min-h-screen items-center justify-center bg-[#090a10] p-6">
          <div className="w-full max-w-sm rounded-2xl border border-white/10 bg-white/[0.04] p-6 text-slate-200">
            <h1 className="text-base font-semibold text-white">Sign in to use the agent</h1>
            <p className="mt-2 text-sm text-slate-400">
              The agent works on your own store, so it needs an active session.
            </p>
            <Link
              href="/login"
              className="mt-4 inline-block rounded-full bg-[#38437a] px-4 py-2 text-sm font-semibold text-white"
            >
              Go to sign in
            </Link>
          </div>
        </main>
      );
    }
    throw err;
  }

  return (
    <div className="agent-scope">
      <StatusProvider>
      <AgentSurface
        storeConnected={storeConnected}
        storeId={storeId}
        defaultShop={defaultShop}
        oauthReady={shopifyConnectConfig().oauthReady}
        oauthBlockedReason={shopifyConnectConfig().blockedReason}
        storeNeedsRenewal={storeNeedsRenewal}
        workspaceLabel={tenantLabel}
        initialPhotoName={latestPhotoName}
      />
      </StatusProvider>
    </div>
  );
}
