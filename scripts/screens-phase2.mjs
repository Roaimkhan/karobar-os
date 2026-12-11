/**
 * Captures the Phase 2 UI: dashboard capabilities, intake wizard, review screen.
 * Seeds everything directly via the service role so the run is deterministic.
 */
import { chromium } from "playwright";
import { createClient } from "@supabase/supabase-js";
import { readFileSync } from "node:fs";
import ws from "ws";

const env = Object.fromEntries(
  readFileSync(new URL("../.env.local", import.meta.url), "utf8")
    .split("\n")
    .filter((l) => l && !l.startsWith("#") && l.includes("="))
    .map((l) => [l.slice(0, l.indexOf("=")).trim(), l.slice(l.indexOf("=") + 1).trim()]),
);

const BASE = "http://localhost:3000";
const admin = createClient(env.NEXT_PUBLIC_SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY, {
  auth: { persistSession: false },
  realtime: { transport: ws },
});

const email = `demo2.${Date.now()}@example.com`;
const { data: created } = await admin.auth.admin.createUser({
  email,
  password: "Demo-Pass-9x!Q",
  email_confirm: true,
});
const userId = created.user.id;

const { data: org } = await admin
  .from("orgs")
  .insert({ name: "Multan Blue Pottery", slug: `mbp-${Date.now().toString(36)}`, created_by: userId })
  .select("id")
  .single();
await admin.from("org_members").insert({ org_id: org.id, user_id: userId, role: "owner" });

const shopDomain = `multan-blue-pottery-${Date.now().toString(36)}.myshopify.com`;
const storeRes = await admin.from("stores").insert({
  org_id: org.id,
  platform: "shopify",
  shop_domain: shopDomain,
  shop_name: "Multan Blue Pottery",
  shop_currency: "PKR",
  connection_status: "connected",
  scopes: ["read_products", "write_products", "read_inventory", "write_inventory"],
  created_by: userId,
  last_verified_at: new Date().toISOString(),
});
if (storeRes.error) throw new Error(`store insert: ${storeRes.error.message}`);

const { data: link } = await admin.auth.admin.generateLink({ type: "magiclink", email });

const browser = await chromium.launch();
const ctx = await browser.newContext({ viewport: { width: 1280, height: 1000 }, deviceScaleFactor: 2 });
const page = await ctx.newPage();
const errors = [];
page.on("console", (m) => m.type() === "error" && errors.push(m.text().slice(0, 160)));
page.on("pageerror", (e) => errors.push("pageerror: " + e.message.slice(0, 160)));

await page.goto(
  `${BASE}/auth/callback?token_hash=${encodeURIComponent(link.properties.hashed_token)}&type=magiclink&next=/dashboard`,
  { waitUntil: "networkidle" },
);

await page.screenshot({ path: "screens/p2-01-dashboard.png", fullPage: true });

await page.goto(`${BASE}/products/new`, { waitUntil: "networkidle" });
await page.screenshot({ path: "screens/p2-02-intake.png", fullPage: true });

// Fill the wizard and let the real flow run (without Gemini -> local path)
await page.setInputFiles("#photo", {
  name: "bowl.png",
  mimeType: "image/png",
  buffer: Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAGQAAABkCAYAAABw4pVUAAACh0lEQVR4nO3aQW7bQAxA0f9Jdz1AjjBHyBF6hB4hR8gReoQeIUfoEXKEHKFH6BFyhB6hR8gReoQeIUfIEXqEHCFH6BF6hB6hR+gReoQeIUfoEXqEHiFH6BF6hB6hR+gReoQeIUfoEXqEHiFH6BF6hB6hR+gReoQeIUfoEXqEHiFH6BF6hB6hR+gReoQeIUfoEXqEHiFH6BF6hB6hR+gReoQeIUfoEXqEHiFH6BF6hB6hR+gReoQeIUfoEXqEHiFH6BF6hB6hR+gReoQeIUfoEXqEHiFH6BF6hB6hR+gReoQeIUfoEXqEHiFH6BF6hB6hR+gReoQeIUfoEXqEHiFH6BF6hB6hR+gReoQeIUfoEXqEHiFH6BF6hB6hR+gReoQeIUfoEXqEHiFH6BF6hB6hR+gReoQeIUfoEXqEHiFH6BF6hB6hR+gReoQeIUfoEXqEHiFH6BF6hB6hR+gReoQeIUfoEXqEHiFH6BF6hB6hR+gReoQeIUfoEXqEHiFH6BF6hB6hR+gReoQeIUfoEXqEHiFH6BF6hB6hR+gReoQeIUfoEXqEHiFH6BF6hB6hR+gReoQeIUfoEXqEHiFH6BF6hB6hR+gReoQeIUfoEXqEHiFH6BF6hB6hR+gReoQeIUfoEXqEHiFH6BF6hB6hR+gReoQeIUfoEXqEHiFH6BF6hB6hR+gReoQeIUfoEXqEHiFH6BF6hB6hR+gReoQeIUfoEXqEHiFH6BF6hB6hR+gReoQeIUfoEXqEHiFH6BF6hB6hR+gReoQeIUfoEXqEHiFH6BF6hB6hR+gReoQeIUfoEXqEHiFH6BF6hB6hR+gReoQeIUfoEXqEHiFH6BF6hB6hR+gReoQeIUfoEXqEHiFH6BF6hB6hR+gReoQeIUfoEXqEHiFH6BF6hB6hR+gReoQeIUfoEXqEHiFH6BF6hB6hR+gReoQeIUfoEXqEHiFH6BF6hB6hR+gReoQeIUfoEXqEHiFH6BF6hB6hR+gReoQeIUfoEXqEHiFH6BF6hB6hR+g//Q/8AcD6T9wAAAAASUVORK5CYII=",
    "base64",
  ),
});
await page.fill('#title_hint', "Blue glazed serving bowl");
await page.fill("#category", "Tableware");
await page.fill("#materials", "Stoneware clay, Cobalt glaze");
await page.fill("#notes", "Made in my Multan studio. Each piece varies slightly.");
await page.fill("#price", "4500");
await page.fill("#stock", "12");
await page.fill("#weight", "850");
await page.fill("#sku", "BOWL-BLUE-01");
await page.screenshot({ path: "screens/p2-03-intake-filled.png", fullPage: true });

await page.getByRole("button", { name: /create listing draft|working/i }).click();
await page.waitForURL(/\/products\/[0-9a-f-]{36}/, { timeout: 90_000 });
await page.waitForLoadState("networkidle");
await page.waitForTimeout(800);
await page.screenshot({ path: "screens/p2-04-review.png", fullPage: true });

console.log("review url:", page.url());
console.log("console errors:", errors.length ? errors : "none");

// Cleanup
const { data: products } = await admin.from("products").select("id").eq("org_id", org.id);
for (const p of products ?? []) {
  await admin.from("product_previews").delete().eq("product_id", p.id);
  await admin.from("agent_runs").delete().eq("product_id", p.id);
  await admin.from("product_media").delete().eq("product_id", p.id);
}
await admin.from("jobs").delete().eq("org_id", org.id);
await admin.from("products").delete().eq("org_id", org.id);
await admin.from("stores").delete().eq("org_id", org.id);
await admin.from("audit_log").delete().eq("org_id", org.id);
await admin.from("org_members").delete().eq("org_id", org.id);
await admin.from("orgs").delete().eq("id", org.id);
await admin.auth.admin.deleteUser(userId);

await browser.close();
console.log("done");
