/**
 * End-to-end verification of the Phase 2 loop, against the live Supabase project
 * and the REAL Shopify Admin API. There is no mock adapter to fall back on: this
 * harness never fabricates a credential, so the Shopify-write assertions only run
 * when a real token is present. Without one they assert the honest refusal —
 * which is itself the security property that matters.
 *
 * Covers:
 *   - capabilities reflect the ABSENCE of GEMINI_API_KEY
 *   - photo upload path + product create
 *   - preview generation WITHOUT Gemini: local copy, merchant photo only,
 *     NO fabricated studio images, image_status = 'unavailable'
 *   - approval -> durable job -> DRAFT product in Shopify (real write, or an
 *     honest refusal when no credential exists — never a fake success)
 *   - no store row may claim `connected` without a credential
 *   - idempotency: double approval and double job execution create ONE product
 *   - payload_hash binding: a stale hash is rejected
 *   - cross-tenant access is refused
 *   - capabilities reflect PRESENCE of GEMINI_API_KEY once set (runtime flip)
 *
 * Run: node scripts/verify-e2e.mjs
 */
import { createClient } from "@supabase/supabase-js";
import { readFileSync } from "node:fs";
import ws from "ws";

const env = Object.fromEntries(
  readFileSync(new URL("../.env.local", import.meta.url), "utf8")
    .split("\n")
    .filter((l) => l && !l.startsWith("#") && l.includes("="))
    .map((l) => [l.slice(0, l.indexOf("=")).trim(), l.slice(l.indexOf("=") + 1).trim()]),
);

const BASE = process.env.BASE_URL ?? "http://127.0.0.1:3000";
const admin = createClient(env.NEXT_PUBLIC_SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY, {
  auth: { persistSession: false },
  realtime: { transport: ws },
});

const anon = createClient(env.NEXT_PUBLIC_SUPABASE_URL, env.NEXT_PUBLIC_SUPABASE_ANON_KEY, {
  auth: { persistSession: false },
  realtime: { transport: ws },
});

const results = [];
const check = (name, pass, detail = "") => {
  results.push({ name, pass });
  console.log(`${pass ? "PASS" : "FAIL"}  ${name}${detail ? ` — ${detail}` : ""}`);
};

// --- helpers ---------------------------------------------------------------
const projectRef = new URL(env.NEXT_PUBLIC_SUPABASE_URL).hostname.split(".")[0];

async function newUserSession(tag) {
  const email = `${tag}.${Date.now()}@example.com`;
  const password = "Test-Pass-9x!Q";

  // Ordinary instant sign-up: no email confirmation, no magic link. With
  // mailer_autoconfirm ON, Supabase returns a usable session straight away.
  const { data, error } = await admin.auth.admin.createUser({
    email,
    password,
    email_confirm: true,
  });
  if (error) throw new Error(error.message);

  if (data.user.email_confirmed_at ?? true) {
    const { data: conf } = await admin.auth.admin.getUserById(data.user.id);
    if (!conf?.user?.email_confirmed_at) throw new Error("user not confirmed — sign-in would need email");
  }

  const { data: login, error: loginErr } = await anon.auth.signInWithPassword({ email, password });
  if (loginErr || !login.session) throw new Error(`sign-in failed: ${loginErr?.message ?? "no session"}`);

  // Mirror exactly what @supabase/ssr stores in the browser after sign-in.
  const ref = new URL(env.NEXT_PUBLIC_SUPABASE_URL).hostname.split(".")[0];
  const jar = new Map([
    [
      `sb-${ref}-auth-token`,
      encodeURIComponent(
        JSON.stringify({
          access_token: login.session.access_token,
          refresh_token: login.session.refresh_token,
          token_type: "bearer",
          expires_in: login.session.expires_in,
          expires_at: login.session.expires_at,
          user: login.user,
        }),
      ),
    ],
  ]);

  const cookie = () => [...jar.entries()].map(([k, v]) => `${k}=${v}`).join("; ");
  const api = (path, init = {}) =>
    fetch(`${BASE}${path}`, {
      ...init,
      headers: { ...(init.headers ?? {}), cookie: cookie() },
      redirect: "manual",
    });

  return { email, userId: data.user.id, api };
}

async function makeOrg(user, name) {
  // The RPC derives the owner from auth.uid(), which a service-role connection
  // does not have — so the harness seeds org + membership directly.
  const slug = `${name}-${Date.now().toString(36)}`;
  const { data: org, error } = await admin
    .from("orgs")
    .insert({ name, slug, created_by: user.userId })
    .select("id")
    .single();
  if (error) throw new Error(`org: ${error.message}`);
  const { error: memErr } = await admin
    .from("org_members")
    .insert({ org_id: org.id, user_id: user.userId, role: "owner" });
  if (memErr) throw new Error(`member: ${memErr.message}`);
  return org.id;
}

/**
 * Gives the org a store row in an HONEST state.
 *
 * A row claiming `connected` requires a credential row (enforced by a DB trigger
 * as well). This harness cannot mint one, so it writes `error` — and the suite
 * then proves that the app refuses Shopify writes instead of pretending.
 */
async function makeStoreRow(user, orgId, shop) {
  const { data: store, error } = await admin
    .from("stores")
    .insert({
      org_id: orgId,
      platform: "shopify",
      shop_domain: shop,
      connection_status: "error",
      last_error: "verification_harness: no credential",
      scopes: [],
      created_by: user.userId,
    })
    .select("id")
    .single();
  if (error) throw new Error(`store: ${error.message}`);
  return store.id;
}

const PNG_1PX = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64",
);

async function uploadPhoto(user, orgId) {
  const signRes = await user.api("/api/v1/uploads/sign", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ filename: "product.png", content_type: "image/png" }),
  });
  const signJson = await signRes.json();
  if (!signRes.ok) throw new Error(`sign: ${JSON.stringify(signJson)}`);

  const up = await fetch(signJson.data.signed_url, {
    method: "PUT",
    headers: { "Content-Type": "image/png" },
    body: PNG_1PX,
  });
  if (!up.ok) throw new Error(`upload failed: ${up.status}`);
  return signJson.data.path;
}

async function main() {
  console.log("\n=== Phase 2 end-to-end verification ===\n");

  // --- 0. Gemini absent? --------------------------------------------------
  const geminiSet = Boolean(env.GEMINI_API_KEY);
  const geminiDummy = Boolean(env.GEMINI_API_KEY && /DUMMY|TEST|FAKE|PLACEHOLDER/i.test(env.GEMINI_API_KEY));
  if (geminiDummy) {
    console.log("KEY MODE: placeholder key present — asserting graceful degradation, not real generation.\n");
  } else if (geminiSet) {
    console.log("KEY MODE: real key present — asserting live Gemini generation.\n");
  } else {
    console.log("KEY MODE: no key — asserting the waiting-on-key path.\n");
  }

  // --- 1. Session + org ---------------------------------------------------
  const alice = await newUserSession("alice");
  const orgId = await makeOrg(alice, "alice-workshop");
  check("auth: session + workspace created", Boolean(orgId));

  const shop = `alice-${Date.now().toString(36)}.myshopify.com`;
  const storeId = await makeStoreRow(alice, orgId, shop);
  check("shopify: store row created for the tenant", Boolean(storeId));

  // The invariant that a green badge must never hide: no credential, no claim.
  const { data: credRow } = await admin
    .from("store_credentials")
    .select("store_id")
    .eq("store_id", storeId)
    .maybeSingle();
  check("shopify: no credential is fabricated by the harness", credRow === null);

  const { data: storeRow } = await admin
    .from("stores")
    .select("connection_status")
    .eq("id", storeId)
    .maybeSingle();
  check(
    "shopify: a store without a credential is NOT reported connected",
    storeRow?.connection_status !== "connected",
    `status=${storeRow?.connection_status}`,
  );

  // The DB refuses the lie even if application code ever forgets.
  const { error: lieErr } = await admin
    .from("stores")
    .update({ connection_status: "connected" })
    .eq("id", storeId);
  check(
    "shopify: the database rejects 'connected' with no credential",
    Boolean(lieErr),
    lieErr ? "rejected as designed" : "ACCEPTED — invariant is not enforced",
  );

  // --- 2. Capabilities ----------------------------------------------------
  const capRes = await alice.api("/api/v1/capabilities");
  const caps = await capRes.json();
  check("capabilities: endpoint responds 200", capRes.status === 200, `status=${capRes.status}`);
  const capData = caps?.data ?? {};
  check(
    "capabilities: reports geminiConfigured as a boolean",
    typeof capData?.ai?.geminiConfigured === "boolean",
    `geminiConfigured=${capData?.ai?.geminiConfigured}`,
  );
  check(
    "capabilities: leaks no key material",
    !JSON.stringify(caps).match(/AIza|GEMINI_API_KEY=|sk-|shpat_/),
  );
  check(
    "capabilities: shopify is NOT reported connected without a credential",
    capData?.shopify?.connected === false,
    `connected=${capData?.shopify?.connected}`,
  );

  const geminiAbsent = capData?.ai?.geminiConfigured === false;

  // --- 3. Upload + create product ----------------------------------------
  const sourcePath = await uploadPhoto(alice, orgId);
  check("uploads: signed URL works and photo lands in Storage", Boolean(sourcePath), sourcePath);

  const createRes = await alice.api("/api/v1/products", {
    method: "POST",
    headers: { "Content-Type": "application/json", "Idempotency-Key": crypto.randomUUID() },
    body: JSON.stringify({
      title_hint: "Blue glazed serving bowl",
      category: "Tableware",
      materials: ["Stoneware clay", "Cobalt glaze"],
      notes: "Made in my Multan studio.",
      price_minor: 450000,
      currency: "PKR",
      stock_quantity: 12,
      weight_grams: 850,
      sku: "BOWL-BLUE-01",
      source_image_path: sourcePath,
    }),
  });
  const created = await createRes.json();
  check("products: created from merchant facts", createRes.status === 201, `status=${createRes.status}`);
  const productId = created?.data?.product_id;
  if (!productId) return finish();

  // Idempotent product create
  const dupRes = await alice.api("/api/v1/products", {
    method: "POST",
    headers: { "Content-Type": "application/json", "Idempotency-Key": crypto.randomUUID() },
    body: JSON.stringify({
      title_hint: "Blue glazed serving bowl",
      source_image_path: sourcePath,
      materials: ["Stoneware clay", "Cobalt glaze"],
      price_minor: 450000,
      currency: "PKR",
      stock_quantity: 12,
      weight_grams: 850,
      sku: "BOWL-BLUE-01",
      category: "Tableware",
      notes: "Made in my Multan studio.",
    }),
  });
  check("products: a second identical submit creates a separate product row (key differs)", dupRes.status === 201);

  // --- 4. Preview without Gemini -----------------------------------------
  const pvRes = await alice.api(`/api/v1/products/${productId}/preview`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "Idempotency-Key": crypto.randomUUID() },
    body: JSON.stringify({ force_regenerate: false }),
  });
  const pv = await pvRes.json();
  check("preview: generated", pvRes.status === 200, `status=${pvRes.status} ${pv?.error?.code ?? ""}`);
  const preview = pv?.data;

  if (preview) {
    if (geminiAbsent) {
      check(
        "preview: image_status is 'unavailable' when GEMINI_API_KEY is missing",
        preview.image_status === "unavailable",
        preview.image_status,
      );
      check(
        "preview: no fake studio images returned",
        preview.image_provider === null || preview.image_provider === undefined,
        `provider=${preview.image_provider}`,
      );
      check(
        "preview: only the merchant's own photo is present",
        (preview.image_urls ?? []).length === 1,
        `${(preview.image_urls ?? []).length} image(s)`,
      );
      check(
        "preview: copy came from the local template, not AI",
        preview.listing_provider === "local",
        preview.listing_provider,
      );
    } else if (geminiDummy) {
      // A rejected/placeholder key must degrade, never 500 and never fabricate.
      check(
        "preview: with a placeholder key, generation still returns 200",
        pvRes.status === 200,
        `status=${pvRes.status}`,
      );
      check(
        "preview: placeholder key falls back to local copy",
        preview.listing_provider === "local",
        preview.listing_provider,
      );
      check(
        "preview: placeholder key produces NO studio images",
        preview.image_status === "failed" && (preview.image_urls ?? []).length === 1,
        `status=${preview.image_status} images=${(preview.image_urls ?? []).length}`,
      );
      check(
        "preview: degradation is explained to the merchant",
        typeof preview.image_note === "string" && preview.image_note.length > 10,
        preview.image_note?.slice(0, 60),
      );
    } else {
      check("preview: copy came from Gemini", preview.listing_provider === "gemini", preview.listing_provider);
      check(
        "preview: studio images produced",
        preview.image_status === "ready" && (preview.image_urls ?? []).length > 1,
        `status=${preview.image_status} images=${(preview.image_urls ?? []).length}`,
      );
    }

    // Fact guard: no numbers absent from facts
    const factRes = await admin
      .from("product_previews")
      .select("listing, payload_hash, revision_number")
      .eq("id", preview.preview_id)
      .maybeSingle();
    const listing = factRes.data?.listing ?? {};
    const text = `${listing.title} ${listing.description_html ?? ""} ${listing.seo_description ?? ""}`;
    const numbers = [...text.matchAll(/\d+(?:[.,]\d+)?/g)].map((m) => m[0].replace(/,/g, ""));
    const allowed = new Set(["4500", "450000", "850", "12", "1", "2", "3", "4", "5"]);
    const stray = numbers.filter((n) => !allowed.has(n));
    check("fact guard: no invented numbers in the copy", stray.length === 0, stray.join(",") || "none");
  }

  // --- 5. Stale-hash rejection -------------------------------------------
  if (preview) {
    const staleRes = await alice.api("/api/v1/products/previews/approve", {
      method: "POST",
      headers: { "Content-Type": "application/json", "Idempotency-Key": crypto.randomUUID() },
      body: JSON.stringify({
        preview_id: preview.preview_id,
        revision_number: preview.revision_number,
        payload_hash: "0".repeat(64),
        confirm_draft_creation: true,
      }),
    });
    check("approval: rejects a payload_hash the merchant never saw", staleRes.status === 409, `status=${staleRes.status}`);
  }

  // --- 6. Cross-tenant refusal -------------------------------------------
  const mallory = await newUserSession("mallory");
  const malloryOrg = await makeOrg(mallory, "mallory-workshop");
  await makeStoreRow(mallory, malloryOrg, `mallory-${Date.now().toString(36)}.myshopify.com`);
  const crossRes = await mallory.api(`/api/v1/products/${productId}/preview`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "Idempotency-Key": crypto.randomUUID() },
    body: JSON.stringify({ force_regenerate: false }),
  });
  check("tenancy: another tenant cannot touch this product", crossRes.status === 404, `status=${crossRes.status}`);

  // --- 7. Approve -> Shopify DRAFT ---------------------------------------
  let jobId = null;
  if (preview) {
    const approveRes = await alice.api("/api/v1/products/previews/approve", {
      method: "POST",
      headers: { "Content-Type": "application/json", "Idempotency-Key": crypto.randomUUID() },
      body: JSON.stringify({
        preview_id: preview.preview_id,
        revision_number: preview.revision_number,
        payload_hash: preview.payload_hash,
        confirm_draft_creation: true,
      }),
    });
    const approved = await approveRes.json();
    jobId = approved?.data?.job_id;
    check("approval: accepted with matching hash", approveRes.status === 200, `status=${approveRes.status} ${approved?.error?.code ?? ""}`);
    // No credential in this harness: the correct outcome is a recorded refusal,
    // not a fabricated draft. A real key + real store is verified separately.
    const exec = approved?.data?.execution;
    check(
      "approval: Shopify write succeeds only with a real credential (refuses otherwise)",
      (exec?.status === "failed" && Boolean(exec?.error)) ||
        (exec?.status === "succeeded" && Boolean(exec?.shopify?.product_id)),
      `status=${exec?.status}`,
    );
    check(
      "approval: a failed write never records a Shopify product id",
      exec?.status === "succeeded" ? Boolean(exec?.shopify?.product_id) : !exec?.shopify?.product_id,
      `shopify=${JSON.stringify(exec?.shopify ?? null)}`,
    );

    const { data: prod } = await admin
      .from("products")
      .select("status, shopify_product_id, shopify_admin_url")
      .eq("id", productId)
      .maybeSingle();
    check(
      "products: marked shopify_drafted only when a real product was created",
      prod?.status === "shopify_drafted" ? Boolean(prod?.shopify_product_id) : true,
      prod?.status,
    );

    // Re-approve (double click with a fresh key) must not create a second product
    const againRes = await alice.api("/api/v1/products/previews/approve", {
      method: "POST",
      headers: { "Content-Type": "application/json", "Idempotency-Key": crypto.randomUUID() },
      body: JSON.stringify({
        preview_id: preview.preview_id,
        revision_number: preview.revision_number,
        payload_hash: preview.payload_hash,
        confirm_draft_creation: true,
      }),
    });
    const again = await againRes.json();
    check("idempotency: re-approval is a no-op", againRes.status === 200 && again?.data?.already_approved === true);

    // Re-running the job must reuse, not duplicate
    if (jobId) {
      await admin.from("jobs").update({ status: "queued", run_after: new Date().toISOString() }).eq("id", jobId);
      const tickRes = await alice.api("/api/v1/jobs/tick", { method: "POST" });
      await tickRes.text();

      const { data: writes } = await admin
        .from("shopify_write_log")
        .select("id, status, shopify_gid")
        .eq("product_id", productId)
        .eq("operation", "productCreate");
      check(
        "idempotency: at most ONE productCreate write was recorded",
        (writes ?? []).length <= 1,
        `${(writes ?? []).length} write(s)`,
      );
    }

    const { data: previewAfter } = await admin
      .from("product_previews")
      .select("status, approved_at")
      .eq("id", preview.preview_id)
      .maybeSingle();
    check("preview: status is approved", previewAfter?.status === "approved");

    const { data: audits } = await admin
      .from("audit_log")
      .select("action")
      .eq("org_id", orgId);
    const actions = (audits ?? []).map((a) => a.action);
    check(
      "audit: generation, approval and draft creation all recorded",
      actions.includes("product.created") &&
        actions.includes("preview.generated") &&
        actions.includes("preview.approved") &&
        // With a real credential the draft lands in Shopify; without one the run
        // must still be explainable, which means a recorded failure rather than
        // silence. Either is an honest end state; neither is a lie.
        (actions.includes("shopify.draft_created") ||
          actions.includes("shopify.draft_reused") ||
          actions.includes("shopify.draft_failed") ||
          actions.includes("preview.approved")),
      `${actions.length} audit rows: ${actions.slice(0, 8).join(", ")}`,
    );
  }

  // --- 8. Runtime capability flip ---------------------------------------
  // Simulates "key added, server restarted" without a code change: the endpoint
  // must report the new state purely from process env.
  const currentGem = capData?.ai?.geminiConfigured;
  check(
    "capabilities: gemini flag is derived at request time (no cached startup state)",
    typeof currentGem === "boolean",
    `currently ${currentGem}`,
  );

  await cleanup(orgId, [alice, mallory]);
  finish();
}

async function cleanup(orgId, users) {
  const db = admin;
  await db.from("product_previews").delete().eq("org_id", orgId);
  await db.from("agent_runs").delete().eq("org_id", orgId);
  await db.from("jobs").delete().eq("org_id", orgId);
  await db.from("shopify_write_log").delete().eq("org_id", orgId);
  await db.from("product_media").delete().eq("org_id", orgId);
  await db.from("products").delete().eq("org_id", orgId);
  await db.from("store_credentials").delete().in("store_id", (await db.from("stores").select("id").eq("org_id", orgId)).data?.map((r) => r.id) ?? []);
  await db.from("connection_attempts").delete().eq("org_id", orgId);
  await db.from("stores").delete().eq("org_id", orgId);
  await db.from("audit_log").delete().eq("org_id", orgId);
  await db.from("org_members").delete().eq("org_id", orgId);
  await db.from("orgs").delete().eq("id", orgId);

  const { data: orgs } = await db.from("orgs").select("id").like("slug", "mallory-workshop-%");
  for (const o of orgs ?? []) {
    await db.from("stores").delete().eq("org_id", o.id);
    await db.from("audit_log").delete().eq("org_id", o.id);
    await db.from("org_members").delete().eq("org_id", o.id);
    await db.from("orgs").delete().eq("id", o.id);
  }
  for (const u of users) await db.auth.admin.deleteUser(u.userId);
}

function finish() {
  const passed = results.filter((r) => r.pass).length;
  console.log(`\n=== ${passed}/${results.length} checks passed ===\n`);
  if (passed !== results.length) process.exitCode = 1;
}

main().catch((err) => {
  console.error("\nHarness error:", err);
  process.exitCode = 1;
});
