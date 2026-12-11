/**
 * Screenshot harness for the demo path.
 * Creates a confirmed user, signs in through the real login form path,
 * then captures /dashboard in both the pre-workspace and workspace states.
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

const admin = createClient(env.NEXT_PUBLIC_SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY, {
  auth: { persistSession: false },
  realtime: { transport: ws },
});

const email = `demo.${Date.now()}@karobar.test`;
const password = "Demo-Pass-9x!Q";
const { data: created } = await admin.auth.admin.createUser({ email, password, email_confirm: true });
const userId = created.user.id;

const browser = await chromium.launch();
const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 }, deviceScaleFactor: 2 });
const page = await ctx.newPage();
const pageErrors = [];
page.on("console", (m) => { if (m.type() === "error") pageErrors.push(m.text().slice(0, 200)); });
page.on("pageerror", (e) => pageErrors.push("pageerror: " + e.message.slice(0, 200)));

// --- login screen ---
await page.goto("http://localhost:3000/login", { waitUntil: "networkidle" });
await page.screenshot({ path: "screens/01-login.png", fullPage: true });

// --- sign in through the real auth callback (email OTP verify) ---
const { data: link, error: linkErr } = await admin.auth.admin.generateLink({ type: "magiclink", email });
if (linkErr) throw linkErr;
const th = link.properties.hashed_token;

await page.goto(
  `http://localhost:3000/auth/callback?token_hash=${encodeURIComponent(th)}&type=magiclink&next=/dashboard`,
  { waitUntil: "networkidle" },
);

// Empty state: no workspace yet
await page.goto("http://localhost:3000/dashboard", { waitUntil: "networkidle" });
await page.screenshot({ path: "screens/02-onboarding.png", fullPage: true });

// Create workspace through the real server action
await page.fill('input[name="name"]', "Multan Blue Pottery");
await page.fill('input[name="slug"]', `multan-blue-${Date.now().toString(36)}`);
await page.locator("form", { has: page.locator('input[name="name"], input[name="shopDomain"]') }).locator('button[type="submit"]').click();
await page.waitForLoadState("networkidle");
await page.screenshot({ path: "screens/03-dashboard-no-store.png", fullPage: true });

// Connect a store through the real server action
await page.fill('input[name="shopDomain"]', "multan-blue-pottery.myshopify.com");
await page.locator("form", { has: page.locator('input[name="shopDomain"]') }).locator('button[type="submit"]').click();
await page.waitForSelector("text=multan-blue-pottery.myshopify.com", { timeout: 30000 });
await page.waitForTimeout(600);
await page.screenshot({ path: "screens/04-dashboard-connected.png", fullPage: true });

console.log("dashboard h1:", await page.locator("h1").first().innerText());
console.log("store monospace:", await page.locator(".mono").first().innerText().catch(() => "n/a"));

// Cleanup
const org = (await admin.from("org_members").select("org_id").eq("user_id", userId)).data?.[0]?.org_id;
if (org) {
  await admin.from("audit_log").delete().eq("org_id", org);
  await admin.from("stores").delete().eq("org_id", org);
  await admin.from("org_members").delete().eq("org_id", org);
  await admin.from("orgs").delete().eq("id", org);
}
await admin.auth.admin.deleteUser(userId);
await browser.close();
console.log("console errors:", pageErrors.length ? pageErrors : "none");
console.log("done");
