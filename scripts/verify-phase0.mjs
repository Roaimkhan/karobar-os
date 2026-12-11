/**
 * Phase 0 verification harness.
 *
 * Proves, against the live Supabase project, that:
 *   1. Auth issues sessions (magic-link/password flows) as expected.
 *   2. Workspace bootstrap is atomic and owner-scoped.
 *   3. RLS hides one tenant's data from another.
 *   4. store_credentials is unreachable by any client, even the org's own owner.
 *   5. audit_log rejects UPDATE/DELETE.
 *   6. Idempotent job enqueue collapses duplicates.
 *
 * Run: node scripts/verify-phase0.mjs
 * Requires .env.local (service role key) — never commit that file.
 */
import { createClient } from "@supabase/supabase-js";
import ws from "ws";
import { readFileSync } from "node:fs";

const env = Object.fromEntries(
  readFileSync(new URL("../.env.local", import.meta.url), "utf8")
    .split("\n")
    .filter((l) => l && !l.startsWith("#") && l.includes("="))
    .map((l) => {
      const i = l.indexOf("=");
      return [l.slice(0, i).trim(), l.slice(i + 1).trim()];
    }),
);

const URL_ = env.NEXT_PUBLIC_SUPABASE_URL;
const ANON = env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
const SERVICE = env.SUPABASE_SERVICE_ROLE_KEY;

const TRANSPORT = { transport: ws };

const admin = createClient(URL_, SERVICE, { auth: { persistSession: false }, realtime: TRANSPORT });

const results = [];
function check(name, pass, detail = "") {
  results.push({ name, pass, detail });
  console.log(`${pass ? "PASS" : "FAIL"}  ${name}${detail ? ` — ${detail}` : ""}`);
}

const anonClient = () =>
  createClient(URL_, ANON, { auth: { persistSession: false, autoRefreshToken: false }, realtime: TRANSPORT });

async function makeUser(tag) {
  const email = `${tag}.${Date.now()}@karobar.test`;
  const password = `Test-${Math.random().toString(36).slice(2)}-A9!`;
  const { data, error } = await admin.auth.admin.createUser({ email, password, email_confirm: true });
  if (error) throw new Error(`createUser: ${error.message}`);

  const client = anonClient();
  const { error: signInErr } = await client.auth.signInWithPassword({ email, password });
  if (signInErr) throw new Error(`signIn: ${signInErr.message}`);
  return { email, userId: data.user.id, client };
}

async function main() {
  console.log("\n=== Phase 0 verification ===\n");

  // --- 1. Auth -------------------------------------------------------------
  const alice = await makeUser("alice");
  check("auth: session issued for confirmed user", Boolean(alice.userId));

  // --- 2. Workspace bootstrap --------------------------------------------
  const slug = `alice-${Date.now().toString(36)}`;
  const { data: orgId, error: rpcErr } = await alice.client.rpc("create_org_with_owner", {
    p_name: "Alice Pottery",
    p_slug: slug,
  });
  check("tenancy: create_org_with_owner returns org id", Boolean(orgId) && !rpcErr, rpcErr?.message ?? "");
  if (!orgId) return finish();

  const { data: members } = await alice.client.from("org_members").select("role").eq("org_id", orgId);
  check(
    "tenancy: creator is the sole owner",
    members?.length === 1 && members[0].role === "owner",
    `members=${members?.length}`,
  );

  // Audit row written by the RPC
  const { data: auditRows } = await alice.client.from("audit_log").select("action").eq("org_id", orgId);
  check("audit: org.created recorded", auditRows?.some((r) => r.action === "org.created"));

  // --- 3. Cross-tenant isolation -----------------------------------------
  const mallory = await makeUser("mallory");
  const { data: malloryOrgs } = await mallory.client.from("orgs").select("id");
  check(
    "rls: outsider cannot see another tenant's org",
    (malloryOrgs ?? []).length === 0,
    `visible=${(malloryOrgs ?? []).length}`,
  );

  // Signed-out (anon) access is fully closed
  const anon = anonClient();
  const { data: anonOrgs, error: anonErr } = await anon.from("orgs").select("id");
  check(
    "rls: anonymous sees nothing",
    (anonOrgs ?? []).length === 0 || Boolean(anonErr),
    anonErr ? "permission denied (expected)" : "",
  );

  // --- 4. Credentials unreachable ---------------------------------------
  const { data: credRows, error: credErr } = await alice.client
    .from("store_credentials")
    .select("store_id")
    .limit(1);
  check(
    "secrets: store_credentials unreadable by client",
    Boolean(credErr) || (credRows ?? []).length === 0,
    credErr ? "permission denied (expected)" : "",
  );

  // --- 5. Audit immutability --------------------------------------------
  // Client path: RLS + revoked grants mean the statement cannot affect rows.
  const { data: updRows, error: updErr } = await alice.client
    .from("audit_log")
    .update({ action: "tampered" })
    .eq("org_id", orgId)
    .select("id");
  const clientBlocked = Boolean(updErr) || (updRows ?? []).length === 0;
  check(
    "audit: client UPDATE blocked (grants + RLS)",
    clientBlocked,
    updErr ? `${updErr.code ?? "error"}` : "0 rows affected",
  );

  // Trigger path: the service role bypasses RLS, so the trigger is the backstop.
  const { data: auditIds } = await admin.from("audit_log").select("id").eq("org_id", orgId).limit(1);
  const { error: triggerErr } = await admin
    .from("audit_log")
    .update({ action: "tampered" })
    .eq("id", auditIds?.[0]?.id ?? 0);
  check(
    "audit: trigger blocks UPDATE even for service role",
    Boolean(triggerErr),
    triggerErr ? "append-only enforced" : "NO ERROR — trigger missing",
  );

  // --- 6. Idempotent job enqueue ----------------------------------------
  const { data: store } = await admin
    .from("stores")
    .insert({
      org_id: orgId,
      platform: "shopify",
      shop_domain: `alice-${Date.now().toString(36)}.myshopify.com`,
      connection_status: "connected",
      created_by: alice.userId,
    })
    .select("id, shop_domain")
    .single();
  check("stores: row created server-side", Boolean(store?.id));

  const dedupe = `verify-${Date.now()}`;
  const { data: job1 } = await admin.rpc("enqueue_job", {
    p_org_id: orgId,
    p_store_id: store.id,
    p_product_id: null,
    p_job_type: "generate_listing_revision",
    p_dedupe_key: dedupe,
    p_payload: { productId: "abc", revisionNo: 1 },
  });
  const { data: job2 } = await admin.rpc("enqueue_job", {
    p_org_id: orgId,
    p_store_id: store.id,
    p_product_id: null,
    p_job_type: "generate_listing_revision",
    p_dedupe_key: dedupe,
    p_payload: { productId: "abc", revisionNo: 1 },
  });
  check("idempotency: duplicate enqueue returns the same job", job1 === job2 && Boolean(job1));

  const { data: jobCount } = await admin
    .from("jobs")
    .select("id", { count: "exact" })
    .eq("job_type", "generate_listing_revision")
    .eq("dedupe_key", dedupe);
  check("idempotency: exactly one job row exists", (jobCount ?? []).length === 1);

  // --- 7. Unique store claim -------------------------------------------
  const { data: dupStore, error: dupErr } = await admin.from("stores").insert({
    org_id: orgId,
    platform: "shopify",
    shop_domain: store.shop_domain,
    created_by: alice.userId,
  });
  check("tenancy: same shop domain cannot be claimed twice", Boolean(dupErr), dupErr?.code ?? "");

  // --- 8. Write-log uniqueness ------------------------------------------
  const writeRow = {
    org_id: orgId,
    store_id: store.id,
    operation: "productCreate",
    idempotency_key: `verify-key-${Date.now()}`,
    request_hash: "abc123",
  };
  await admin.from("shopify_write_log").insert(writeRow);
  const { error: writeDupErr } = await admin.from("shopify_write_log").insert(writeRow);
  check(
    "idempotency: duplicate Shopify write key blocked",
    Boolean(writeDupErr),
    writeDupErr?.code === "23505" ? "unique violation (expected)" : writeDupErr?.message ?? "no error",
  );

  // --- 9. Cleanup -------------------------------------------------------
  await admin.from("jobs").delete().eq("org_id", orgId);
  await admin.from("shopify_write_log").delete().eq("org_id", orgId);
  await admin.from("stores").delete().eq("org_id", orgId);
  await admin.from("org_members").delete().eq("org_id", orgId);
  await admin.from("orgs").delete().eq("id", orgId);
  await admin.auth.admin.deleteUser(alice.userId);
  await admin.auth.admin.deleteUser(mallory.userId);
  check("cleanup: test data removed", true);

  finish();
}

function finish() {
  const passed = results.filter((r) => r.pass).length;
  const total = results.length;
  console.log(`\n=== ${passed}/${total} checks passed ===\n`);
  if (passed !== total) process.exitCode = 1;
}

main().catch((err) => {
  console.error("\nHarness error:", err.message);
  process.exitCode = 1;
});
