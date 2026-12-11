import Link from "next/link";
import { requireTenant } from "@/lib/tenancy";
import { createClient } from "@/lib/supabase/server";
import { createOrgAction, connectStoreAction, disconnectStoreAction } from "@/app/actions";
import { FlashForm } from "@/components/flash-form";
import { AppError } from "@/lib/errors";
import { geminiConfigured, GEMINI_IMAGE_MODEL } from "@/lib/gemini";
import { shopifyConnectConfig } from "@/lib/shopify/connect-config";
import { ShopifyConnect } from "@/components/shopify-connect";
import { getCredentialSummary } from "@/lib/shopify/credentials";

export const dynamic = "force-dynamic";

export default async function DashboardPage() {
  let tenant: Awaited<ReturnType<typeof requireTenant>> | null = null;
  let noOrg = false;

  try {
    tenant = await requireTenant();
  } catch (err) {
    if (err instanceof AppError && err.code === "no_org") noOrg = true;
    else throw err;
  }

  if (noOrg || !tenant) return <Onboarding />;

  const supabase = await createClient();

  const [{ data: org }, { data: stores }, { data: products }, { data: pendingApprovals }] = await Promise.all([
    supabase.from("orgs").select("id, name, slug, currency").eq("id", tenant.orgId).maybeSingle(),
    supabase
      .from("stores")
      .select("id, shop_domain, shop_name, connection_status, last_verified_at, scopes")
      .eq("org_id", tenant.orgId)
      .order("created_at", { ascending: true }),
    supabase
      .from("products")
      .select("id, title_hint, status, created_at, shopify_product_id, shopify_admin_url")
      .eq("org_id", tenant.orgId)
      .order("created_at", { ascending: false })
      .limit(8),
    supabase
      .from("approvals")
      .select("id, action_type, created_at")
      .eq("org_id", tenant.orgId)
      .eq("status", "pending"),
  ]);

  // Only a genuinely connected store counts. A revoked row must NOT keep the
  // "Disconnect store" UI on screen — it has to offer Connect again, otherwise a
  // merchant who disconnects can never reconnect.
  const store = (stores ?? []).find((s) => s.connection_status === "connected") ?? null;
  const connectedCount = (stores ?? []).filter((s) => s.connection_status === "connected").length;
  const shopifyMode = (process.env.SHOPIFY_MODE ?? "mock").toLowerCase();
  const aiReady = geminiConfigured();
  const { mode: connectMode, oauthReady, defaultShop } = shopifyConnectConfig();
  const cred = store ? await getCredentialSummary(store.id) : null;

  return (
    <>
      <h1>{org?.name ?? "Your workshop"}</h1>
      <p className="muted" style={{ marginBottom: 26 }}>
        One photo in, a reviewed listing and a running shop out. Every change to your store waits for
        your approval.
      </p>

      <div className="steps">
        <div className="step done">
          <span className="n">Step 1</span>
          Account created
        </div>
        <div className={`step ${store ? "done" : "current"}`}>
          <span className="n">Step 2</span>
          Connect Shopify store
        </div>
        <div className={`step ${store ? "current" : ""}`}>
          <span className="n">Step 3</span>
          Create your first listing
        </div>
        <div className="step">
          <span className="n">Step 4</span>
          Turn on ops agents
        </div>
      </div>

      <div className="card">
        <h2>What&apos;s active right now</h2>
        <table>
          <tbody>
            <tr>
              <td style={{ width: 240 }} className="muted">Shopify connection</td>
              <td>
                <span className={`badge ${store ? "ok" : "warn"}`}>
                  {store ? "connected" : "not connected"}
                </span>
                {store ? <span className="muted small"> · {store.shop_domain}</span> : null}
              </td>
            </tr>
            <tr>
              <td className="muted">AI studio photos</td>
              <td>
                <span className={`badge ${aiReady ? "ok" : "warn"}`}>
                  {aiReady ? "ready" : "waiting on GEMINI_API_KEY"}
                </span>
                {aiReady ? (
                  <span className="muted small"> · {GEMINI_IMAGE_MODEL}</span>
                ) : (
                  <span className="muted small">
                    {" "}— listings still generate using your own photo and facts
                  </span>
                )}
              </td>
            </tr>
            <tr>
              <td className="muted">Shopify OAuth</td>
              <td>
                <span className={`badge ${oauthReady ? "ok" : "warn"}`}>
                  {oauthReady ? "configured" : "not configured"}
                </span>
                {!oauthReady ? (
                  <span className="muted small"> — custom app token still supported</span>
                ) : null}
              </td>
            </tr>
          </tbody>
        </table>
      </div>

      <div className="grid grid-3">
        <Stat label="Connected stores" value={String(connectedCount)} />
        <Stat label="Products in pipeline" value={String(products?.length ?? 0)} />
        <Stat label="Awaiting your approval" value={String(pendingApprovals?.length ?? 0)} />
      </div>

      <div className="card" style={{ marginTop: 6 }}>
        <h2>Shopify connection</h2>
        {store ? (
          <>
            <table style={{ marginBottom: 16 }}>
              <tbody>
                <tr>
                  <td style={{ width: 180 }} className="muted">Store</td>
                  <td>
                    <strong className="mono">{store.shop_domain}</strong>
                  </td>
                </tr>
                <tr>
                  <td className="muted">Status</td>
                  <td>
                    <span className={`badge ${store.connection_status === "connected" ? "ok" : "off"}`}>
                      {store.connection_status}
                    </span>
                  </td>
                </tr>
                <tr>
                  <td className="muted">Adapter mode</td>
                  <td>
                    <span className={`badge ${shopifyMode === "live" ? "ok" : "warn"}`}>{shopifyMode}</span>
                    {shopifyMode === "mock" ? (
                      <span className="muted small"> — writes go to an in-memory Shopify, no live store touched</span>
                    ) : null}
                  </td>
                </tr>
                <tr>
                  <td className="muted">Auth</td>
                  <td>
                    <span className="badge">{cred?.authMode ?? "none"}</span>
                    {cred?.accessTokenExpiresAt ? (
                      <span className="muted small">
                        {" "}· refreshes automatically (expires{" "}
                        {new Date(cred.accessTokenExpiresAt).toLocaleString()})
                      </span>
                    ) : null}
                  </td>
                </tr>
                <tr>
                  <td className="muted">Scopes</td>
                  <td className="mono small">{store.scopes?.join(", ") || "—"}</td>
                </tr>
              </tbody>
            </table>

            <div style={{ display: "flex", gap: 12, flexWrap: "wrap", alignItems: "flex-start" }}>
              <div>
                <Link href="/products/new">
                  <button type="button">Create a listing</button>
                </Link>
                <div className="muted small" style={{ marginTop: 6 }}>
                  One photo, your facts, a reviewed draft.
                </div>
              </div>
              <div>
                <FlashForm
                  action={disconnectStoreAction}
                  submitLabel="Disconnect store"
                  pendingLabel="Disconnecting…"
                  variant="ghost"
                >
                  <input type="hidden" name="storeId" value={store.id} />
                </FlashForm>
              </div>
            </div>
          </>
        ) : (
          <>
            {connectMode === "direct" ? (
              <>
                <p className="muted">
                  Connect the store these agents should operate. Enter its{" "}
                  <code>.myshopify.com</code> address; we verify access with Shopify straight away
                  and report exactly what was granted.
                </p>
                <FlashForm
                  action={connectStoreAction}
                  submitLabel="Connect store"
                  pendingLabel="Checking with Shopify…"
                >
                  <div style={{ marginBottom: 12 }}>
                    <label htmlFor="shopDomain">Store address</label>
                    <input
                      id="shopDomain"
                      name="shopDomain"
                      placeholder="your-shop.myshopify.com"
                      defaultValue={defaultShop ?? ""}
                      autoComplete="off"
                      spellCheck={false}
                      style={{ marginBottom: 4 }}
                    />
                    <p className="muted small" style={{ marginTop: 0 }}>
                      The <code>.myshopify.com</code> address. The Shopify app must belong to the
                      same organization as this store.
                    </p>
                  </div>
                </FlashForm>
              </>
            ) : (
              <>
                <p className="muted">
                  Connect the store these agents should operate. One click — Shopify opens in a
                  small window, you approve, and it closes itself. Your workspace stays exactly
                  where it is.
                </p>
                <ShopifyConnect
                  oauthReady={oauthReady}
                  defaultShop={defaultShop}
                  hasStore={false}
                />
              </>
            )}
          </>
        )}
      </div>

      <div className="card">
        <h2>Recent products</h2>
        {products?.length ? (
          <table>
            <thead>
              <tr>
                <th>Product</th>
                <th>Status</th>
                <th>Created</th>
              </tr>
            </thead>
            <tbody>
              {products.map((p) => (
                <tr key={p.id}>
                  <td>
                    <Link href={`/products/${p.id}`}>{p.title_hint ?? "Untitled draft"}</Link>
                  </td>
                  <td>
                    <span className="badge">{p.status.replace(/_/g, " ")}</span>
                  </td>
                  <td className="muted small">{new Date(p.created_at).toLocaleDateString()}</td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : (
          <p className="muted">
            No products yet. Once you connect a store, upload a photo and the agents will draft your first
            listing.
          </p>
        )}
      </div>
    </>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="card" style={{ marginBottom: 0 }}>
      <div className="muted small">{label}</div>
      <div style={{ fontSize: "1.9rem", fontFamily: "ui-serif, Georgia, serif", lineHeight: 1.2 }}>{value}</div>
    </div>
  );
}

function Onboarding() {
  return (
    <>
      <h1>Create your workspace</h1>
      <p className="muted" style={{ maxWidth: 560 }}>
        A workspace holds one workshop: its Shopify stores, products, agent runs, and the approval history
        of every change made to your shop.
      </p>
      <div className="card" style={{ maxWidth: 520 }}>
        <FlashForm action={createOrgAction} submitLabel="Create workspace" pendingLabel="Creating…">
          <label htmlFor="name">Workshop name</label>
          <input id="name" name="name" placeholder="Multan Blue Pottery" required />

          <label htmlFor="slug" style={{ marginTop: 14 }}>
            Workspace handle
          </label>
          <input id="slug" name="slug" placeholder="multan-blue-pottery" required />
          <p className="muted small" style={{ marginTop: 8 }}>
            Lowercase letters, numbers and dashes. Used in your workspace URL.
          </p>
        </FlashForm>
      </div>
    </>
  );
}
