import { readFileSync } from "node:fs";
import ws from "ws";
import { chromium } from "playwright";

const BASE = process.env.BASE_URL ?? "https://karobar-os-ochre.vercel.app";
const env = Object.fromEntries(
  readFileSync(".env.local", "utf8")
    .split("\n")
    .filter((l) => l && !l.startsWith("#") && l.includes("="))
    .map((l) => [l.slice(0, l.indexOf("=")).trim(), l.slice(l.indexOf("=") + 1).trim()]),
);
const { createClient } = await import("@supabase/supabase-js");
const admin = createClient(env.NEXT_PUBLIC_SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY, {
  auth: { persistSession: false },
  realtime: { transport: ws },
});
const { data: link } = await admin.auth.admin.generateLink({ type: "magiclink", email: "roimkhan459@gmail.com" });
const th = new URL(link.properties.action_link).searchParams.get("token_hash") ?? link.properties.hashed_token;
const ver = await fetch(`${env.NEXT_PUBLIC_SUPABASE_URL}/auth/v1/verify?token=${th}&type=magiclink`, {
  headers: { apikey: env.NEXT_PUBLIC_SUPABASE_ANON_KEY },
  redirect: "manual",
});
const f = new URLSearchParams((ver.headers.get("location") ?? "").split("#")[1] ?? "");
const ref = env.NEXT_PUBLIC_SUPABASE_URL.match(/https:\/\/([a-z0-9]+)\./)[1];
const host = new URL(BASE).hostname;
const value = JSON.stringify({
  access_token: f.get("access_token"),
  refresh_token: f.get("refresh_token"),
  expires_at: Math.floor(Date.now() / 1000) + 3600,
  expires_in: 3600,
  token_type: "bearer",
  user: JSON.parse(Buffer.from(f.get("access_token").split(".")[1], "base64url").toString()),
});

const b = await chromium.launch();
const ctx = await b.newContext({ viewport: { width: 1280, height: 900 } });
await ctx.addCookies([{ name: `sb-${ref}-auth-token`, value, domain: host, path: "/" }]);
const p = await ctx.newPage();
let studioCount = 0;
const progress = [];
p.on("response", async (r) => {
  if (r.url().includes("voice/turn")) {
    try {
      const t = await r.text();
      for (const line of t.split("\n").filter(Boolean)) {
        const j = JSON.parse(line);
        if (j.kind === "progress") progress.push(`${j.event}: ${(j.message ?? "").slice(0, 60)}`);
        if (j.event === "images_ready") studioCount = (j.data?.image_urls ?? []).length;
        if (j.kind === "voice") console.log("VOICE ready:", j.ready_for_studio_images, "auto:", j.auto_started);
      }
    } catch {}
  }
});

await p.goto(`${BASE}/agent`, { waitUntil: "domcontentloaded" });
await p.waitForTimeout(4000);
await p.screenshot({ path: "/home/user/prod3-empty.png" });
console.log("hero present:", await p.getByText("KAROBARFLOW").count());

await p.setInputFiles('input[type="file"]', "/home/user/uploads/Screenshot from 2026-12-12 01-26-32.png");
await p.waitForTimeout(3000);
const input = p.locator("input[placeholder]").first();
await input.fill("glass bowl, 4500 rupees, 20 pieces in stock");
await input.press("Enter");

for (let i = 0; i < 40; i++) {
  if (await p.getByRole("button", { name: /Upload to Shopify/ }).count()) break;
  await p.waitForTimeout(3000);
}
await p.waitForTimeout(1500);
console.log("progress:", progress.join(" | "));
console.log("studio images:", studioCount);
console.log("studio card imgs:", await p.locator('img[alt^="Studio variation"]').count());
console.log("counter:", await p.locator("text=/^\\d+ \\/ \\d+$/").first().textContent().catch(() => "none"));
await p.screenshot({ path: "/home/user/prod3-ready.png" });

// variant toggling
const next = p.getByRole("button", { name: "Next variation" });
if (await next.count()) {
  await next.click();
  await p.waitForTimeout(600);
  console.log("after next:", await p.locator("text=/^\\d+ \\/ \\d+$/").first().textContent());
  await p.screenshot({ path: "/home/user/prod3-variant.png" });
}

const docked = await p.locator('div[class*="fixed inset-x-0 bottom-0"]').count();
console.log("composer docked:", docked);
console.log("sidebar icon sample:", await p.locator("aside button").nth(1).innerHTML().then((h) => h.slice(0, 80)));
await b.close();
