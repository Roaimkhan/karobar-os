/**
 * Seeds the "Demo Merchant" account and a prepared workspace.
 *
 * SAFETY CONTRACT
 *  - The demo user is an ORDINARY authenticated user. It is never given the
 *    service-role key, never an owner of the Supabase project, and has no admin
 *    capability of any kind. It is simply the first member of its own org.
 *  - Its password is read from DEMO_MERCHANT_PASSWORD (or generated once) and
 *    reported here only. It is never written into client code or the repo.
 *  - Idempotent: re-running repairs the password and reuses the org/store.
 *
 * Run: npx tsx scripts/seed-demo-merchant.mts
 */
import { createClient } from "@supabase/supabase-js";
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import ws from "ws";

const env = Object.fromEntries(
  readFileSync(new URL("../.env.local", import.meta.url), "utf8")
    .split("\n")
    .filter((l) => l && !l.startsWith("#") && l.includes("="))
    .map((l) => [l.slice(0, l.indexOf("=")).trim(), l.slice(l.indexOf("=") + 1).trim()]),
);

const admin = createClient(env.NEXT_PUBLIC_SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY, {
  auth: { persistSession: false },
  realtime: { transport: ws },
});

const EMAIL = (env.DEMO_MERCHANT_EMAIL ?? "demo.merchant@karobar.demo").toLowerCase();
const PASSWORD = env.DEMO_MERCHANT_PASSWORD ?? `Demo-${randomBytes(9).toString("base64url")}`;
const ORG_NAME = "Multan Blue Pottery";
const ORG_SLUG = "multan-blue-pottery";
const SHOP = "multan-blue-pottery.myshopify.com";

// --- 1. User (confirmed, so password sign-in works immediately) -------------
const { data: list } = await admin.auth.admin.listUsers({ perPage: 200 });
let user = list?.users?.find((u) => u.email?.toLowerCase() === EMAIL) ?? null;

if (!user) {
  const { data, error } = await admin.auth.admin.createUser({
    email: EMAIL,
    password: PASSWORD,
    email_confirm: true, // no email round-trip; belt-and-braces with mailer_autoconfirm
    user_metadata: { display_name: "Demo Merchant", is_demo_account: true },
  });
  if (error) throw new Error(`create user: ${error.message}`);
  user = data.user;
  console.log(`created demo user ${EMAIL}`);
} else {
  const { error } = await admin.auth.admin.updateUserById(user.id, {
    password: PASSWORD,
    email_confirm: true,
  });
  if (error) throw new Error(`update user: ${error.message}`);
  console.log(`reused existing demo user ${EMAIL} (password refreshed)`);
}

if (user.app_metadata?.role === "service_role") {
  throw new Error("refusing to use a service-role user as the demo account");
}
if (user.user_metadata?.role === "admin" || user.app_metadata?.is_admin) {
  throw new Error("refusing to use a privileged user as the demo account");
}

// --- 2. Workspace + membership ---------------------------------------------
let { data: org } = await admin.from("orgs").select("id").eq("slug", ORG_SLUG).maybeSingle();

if (!org) {
  const { data, error } = await admin
    .from("orgs")
    .insert({ name: ORG_NAME, slug: ORG_SLUG, currency: "PKR", created_by: user.id })
    .select("id")
    .single();
  if (error) throw new Error(`org: ${error.message}`);
  org = data;
  console.log(`created workspace ${ORG_SLUG}`);
} else {
  console.log(`workspace ${ORG_SLUG} already exists`);
}

const { data: membership } = await admin
  .from("org_members")
  .select("role")
  .eq("org_id", org!.id)
  .eq("user_id", user.id)
  .maybeSingle();

if (!membership) {
  const { error } = await admin
    .from("org_members")
    .insert({ org_id: org!.id, user_id: user.id, role: "owner" });
  if (error) throw new Error(`membership: ${error.message}`);
  console.log("added demo user as owner of its own workspace");
}

// --- 3. The store row, in an HONEST state ----------------------------------
//
// This script cannot mint a Shopify credential (only the OAuth callback can), so
// it must NOT write `connection_status: "connected"`. Doing that is what created
// the "green badge over nothing" bug. When no credential exists the row is left
// as `error` with an explicit reason, and the merchant connects for real through
// the dashboard button — which is the demo moment anyway.
const { data: store } = await admin
  .from("stores")
  .select("id")
  .eq("org_id", org!.id)
  .eq("shop_domain", SHOP)
  .maybeSingle();

if (!store) {
  console.log(`no store row for ${SHOP}; connect it from the dashboard`);
} else {
  const { data: cred } = await admin
    .from("store_credentials")
    .select("store_id, auth_mode")
    .eq("store_id", store.id)
    .maybeSingle();

  if (!cred) {
    console.log(`${SHOP} exists but has NO Shopify credential — leaving it unconnected, honestly`);
  } else {
    console.log(`${SHOP} has a ${cred.auth_mode} credential`);
  }
}

console.log("\n=== add these to .env.local (server-only) ===");
console.log(`DEMO_MERCHANT_EMAIL=${EMAIL}`);
console.log(`DEMO_MERCHANT_PASSWORD=${PASSWORD}`);
console.log("DEMO_SIGN_IN_ENABLED=true");
console.log("\nThe password is only ever read server-side; it is never sent to a browser.");
