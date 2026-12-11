/**
 * Verifies the email-free auth story against the running app.
 *
 *  1. no email is required for signup (mailer_autoconfirm) — signup yields a session
 *  2. password sign-in works instantly, and the session cookie authenticates SSR
 *  3. the demo merchant button signs in through the real password path
 *  4. /api/v1/auth/config is public, correct, and leaks NO secret material
 *  5. wrong password cannot mint a session
 *  6. RLS still applies: the session cannot read another tenant's rows
 *
 * Run: node scripts/verify-auth.mjs   (expects the app on :3000)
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

const BASE = process.env.BASE_URL || "http://localhost:3000";
const results = [];
const check = (name, pass, detail = "") => {
  results.push({ name, pass });
  console.log(`${pass ? "PASS" : "FAIL"}  ${name}${detail ? ` — ${detail}` : ""}`);
};

const anon = createClient(env.NEXT_PUBLIC_SUPABASE_URL, env.NEXT_PUBLIC_SUPABASE_ANON_KEY, {
  auth: { persistSession: false },
  realtime: { transport: ws },
});
const admin = createClient(env.NEXT_PUBLIC_SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY, {
  auth: { persistSession: false },
  realtime: { transport: ws },
});

console.log("\n=== auth verification (email-free) ===\n");

// --- 1. instant signup, no confirmation email ------------------------------
const email = `merchant.${Date.now()}@example.com`;
const password = "Karobar-Demo-9x!Q";
const { data: signed, error: signErr } = await anon.auth.signUp({ email, password });
check("signup: returns a session with no email round-trip", Boolean(signed?.session), signErr?.message ?? "session issued");

if (signed?.user) {
  const { data: conf } = await admin.auth.admin.getUserById(signed.user.id);
  check("signup: user is already email-confirmed", Boolean(conf?.user?.email_confirmed_at), conf?.user?.email_confirmed_at ?? "null");
}

// --- 2. password sign-in + cookie authenticity ----------------------------
const { data: login, error: loginErr } = await anon.auth.signInWithPassword({ email, password });
check("password: sign-in succeeds immediately", Boolean(login?.session), loginErr?.message ?? "ok");

if (login?.session) {
  // The SSR app must accept the access token as a session cookie.
  const ref = new URL(env.NEXT_PUBLIC_SUPABASE_URL).hostname.split(".")[0];
  const cookieName = `sb-${ref}-auth-token`;
  const value = encodeURIComponent(
    JSON.stringify({
      access_token: login.session.access_token,
      refresh_token: login.session.refresh_token,
      token_type: "bearer",
      expires_in: login.session.expires_in,
      expires_at: login.session.expires_at,
      user: login.user,
    }),
  );
  const res = await fetch(`${BASE}/dashboard`, {
    headers: { cookie: `${cookieName}=${value}` },
    redirect: "manual",
  });
  check("session: SSR app accepts the cookie (not bounced to /login)", res.status === 200, `status=${res.status}`);

  const api = await fetch(`${BASE}/api/v1/capabilities`, {
    headers: { cookie: `${cookieName}=${value}` },
  });
  check("session: authenticated API call works", api.status === 200 || api.status === 409, `status=${api.status}`);
}

// --- 3. wrong password is refused ----------------------------------------
const { error: badErr } = await anon.auth.signInWithPassword({ email, password: "wrong-password-123" });
check("password: wrong password cannot mint a session", Boolean(badErr), badErr?.message ?? "NO ERROR — SECURITY BUG");

// --- 4. demo merchant ----------------------------------------------------
const demoEmail = (env.DEMO_MERCHANT_EMAIL ?? "").toLowerCase();
const demoPass = env.DEMO_MERCHANT_PASSWORD ?? "";
if (demoEmail && demoPass) {
  const { data: demo, error: demoErr } = await anon.auth.signInWithPassword({
    email: demoEmail,
    password: demoPass,
  });
  check("demo: demo merchant signs in with password", Boolean(demo?.session), demoErr?.message ?? "ok");

  if (demo?.user) {
    const claims = JSON.parse(Buffer.from(demo.session.access_token.split(".")[1], "base64").toString());
    check("demo: demo user is NOT a service role / admin", claims.role === "authenticated", `role=${claims.role}`);

    const { data: mem } = await admin
      .from("org_members")
      .select("org_id, role")
      .eq("user_id", demo.user.id)
      .limit(1)
      .maybeSingle();
    check("demo: demo user has its own workspace", Boolean(mem?.org_id), `role=${mem?.role ?? "none"}`);

    // RLS: the demo session must not see another tenant's org.
    const demoClient = createClient(env.NEXT_PUBLIC_SUPABASE_URL, env.NEXT_PUBLIC_SUPABASE_ANON_KEY, {
      auth: { persistSession: false },
      realtime: { transport: ws },
      global: { headers: { Authorization: `Bearer ${demo.session.access_token}` } },
    });
    const { data: otherOrg } = await demoClient
      .from("orgs")
      .select("id")
      .neq("id", mem?.org_id ?? "00000000-0000-0000-0000-000000000000");
    check("demo: RLS hides other tenants' orgs", (otherOrg ?? []).length === 0, `visible=${(otherOrg ?? []).length}`);

    const { data: creds } = await demoClient.from("store_credentials").select("id").limit(1);
    check("demo: store_credentials unreadable by the session", (creds ?? []).length === 0, `${(creds ?? []).length} rows`);
  }
} else {
  check("demo: env configured", false, "DEMO_MERCHANT_EMAIL / PASSWORD missing");
}

// --- 5. public auth config ----------------------------------------------
const cfgRes = await fetch(`${BASE}/api/v1/auth/config`);
const cfgBody = await cfgRes.text();
check("config: endpoint is public (no session)", cfgRes.status === 200, `status=${cfgRes.status}`);

let cfg = {};
try {
  cfg = JSON.parse(cfgBody);
} catch {
  check("config: returns JSON", false, cfgBody.slice(0, 60));
}
check("config: advertises email+password", cfg.emailPassword === true);
check("config: advertises demo sign-in", cfg.demo === true, `demoEmail=${cfg.demoEmail}`);
check("config: no email confirmation loop", cfg.emailConfirmationRequired === false);

const secretish = [env.DEMO_MERCHANT_PASSWORD, env.SUPABASE_SERVICE_ROLE_KEY, env.TOKEN_ENCRYPTION_KEY, env.NEXT_PUBLIC_SUPABASE_ANON_KEY].filter(Boolean);
check(
  "config: leaks NO secret material",
  secretish.every((s) => !cfgBody.includes(s)) && !/password|secret|service_role|eyJhbGciOi/.test(cfgBody.replace(/"demoEmail"/g, "")),
  "clean",
);

// --- cleanup -------------------------------------------------------------
if (signed?.user) await admin.auth.admin.deleteUser(signed.user.id);
const { data: orgs } = await admin.from("orgs").select("id,slug").like("slug", "demo-verify-%");
for (const o of orgs ?? []) await admin.from("orgs").delete().eq("id", o.id);

const failed = results.filter((r) => !r.pass);
console.log(`\n=== ${results.length - failed.length}/${results.length} checks passed ===\n`);
process.exit(failed.length ? 1 : 0);
