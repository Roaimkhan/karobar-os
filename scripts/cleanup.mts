/** Removes test/orphaned rows created by the verification + screenshot harnesses. */
import { createClient } from "@supabase/supabase-js";
import { readFileSync } from "node:fs";
import ws from "ws";

const env = Object.fromEntries(
  readFileSync(new URL("../.env.local", import.meta.url), "utf8")
    .split("\n")
    .filter((l) => l && !l.startsWith("#") && l.includes("="))
    .map((l) => [l.slice(0, l.indexOf("=")).trim(), l.slice(l.indexOf("=") + 1).trim()]),
);

const db = createClient(env.NEXT_PUBLIC_SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY, {
  auth: { persistSession: false },
  realtime: { transport: ws },
});

/** The demo workspace is permanent infrastructure — never delete it. */
const DEMO_SLUG = process.env.DEMO_ORG_SLUG ?? "multan-blue-pottery";
const DEMO_EMAIL = (process.env.DEMO_MERCHANT_EMAIL ?? "demo.merchant@karobar.demo").toLowerCase();

const { data: orgs } = await db
  .from("orgs")
  .select("id, slug")
  .or(
    "slug.like.mbp-%,slug.like.alice-workshop-%,slug.like.mallory-workshop-%,slug.like.multan-blue-%,slug.like.demo-%",
  )
  .neq("slug", DEMO_SLUG);

for (const o of orgs ?? []) {
  const { data: prods } = await db.from("products").select("id").eq("org_id", o.id);
  for (const p of prods ?? []) {
    await db.from("product_previews").delete().eq("product_id", p.id);
  }
  for (const t of [
    "agent_runs",
    "jobs",
    "shopify_write_log",
    "product_media",
    "products",
    "store_credentials",
    "stores",
    "shopify_oauth_states",
    "approvals",
    "agent_actions",
    "audit_log",
    "org_members",
  ]) {
    await db.from(t).delete().eq("org_id", o.id);
  }
  await db.from("orgs").delete().eq("id", o.id);
}

const {
  data: { users },
} = await db.auth.admin.listUsers({ perPage: 200 });
let deleted = 0;
for (const u of users ?? []) {
  const addr = (u.email ?? "").toLowerCase();
  if (addr === DEMO_EMAIL) continue; // keep the demo account
  if (/^(demo|demo2|alice|mallory|redirectcheck|linkcheck|dbg|verify)\./.test(addr)) {
    await db.auth.admin.deleteUser(u.id);
    deleted++;
  }
}

const counts: Record<string, number | null> = {};
for (const t of ["orgs", "stores", "products", "product_previews", "jobs", "audit_log"]) {
  const { count } = await db.from(t).select("*", { count: "exact", head: true });
  counts[t] = count;
}

console.log(`removed ${(orgs ?? []).length} test org(s), ${deleted} test user(s)`);
console.log("remaining rows:", counts);
