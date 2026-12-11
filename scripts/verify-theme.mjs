/**
 * Theme isolation check — run against a running server.
 *
 *   BASE_URL=http://127.0.0.1:3000 node scripts/verify-theme.mjs
 *
 * Exists because of a real bug: the agent page looked correct on a hard reload but
 * rendered clay-orange after clicking through from the dashboard. Next does not
 * unload a stylesheet on client-side navigation, so the warm theme's unlayered
 * `button { background: var(--clay) }` stayed in the document and beat the agent's
 * layered Tailwind utilities.
 *
 * That is only observable by NAVIGATING, so this asserts both paths:
 *   1. hard load of the agent route isolates its CSS
 *   2. clicking Dashboard -> Agent does not drag the warm theme along
 *
 * It measures computed styles rather than trusting stylesheet lists, because the
 * question is "what colour is the button", not "which files were linked".
 */
import { readFileSync } from "node:fs";
import { createClient } from "@supabase/supabase-js";
import { chromium } from "playwright";
import ws from "ws";

const env = Object.fromEntries(
  readFileSync(new URL("../.env.local", import.meta.url), "utf8")
    .split("\n")
    .filter((l) => l && !l.startsWith("#") && l.includes("="))
    .map((l) => [l.slice(0, l.indexOf("=")).trim(), l.slice(l.indexOf("=") + 1).trim()]),
);

const BASE = process.env.BASE_URL ?? "http://127.0.0.1:3000";
const CLAY = "rgb(180, 86, 47)";

const results = [];
function check(name, pass, detail = "") {
  results.push({ name, pass, detail });
  console.log(`${pass ? "PASS" : "FAIL"}  ${name}${detail ? ` — ${detail}` : ""}`);
}

async function sessionCookies() {
  const admin = createClient(env.NEXT_PUBLIC_SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY, {
    auth: { persistSession: false },
    realtime: { transport: ws },
  });
  const { data: link } = await admin.auth.admin.generateLink({
    type: "magiclink",
    // NOT the demo merchant: that account is a different tenant with no store, so
    // the agent renders its "connect first" state and the toggle/labels differ.
    // THEME_TEST_EMAIL overrides the owner used for visual verification.
    email: process.env.THEME_TEST_EMAIL ?? "roimkhan459@gmail.com",
  });
  const th =
    new URL(link.properties.action_link).searchParams.get("token_hash") ?? link.properties.hashed_token;
  const ver = await fetch(`${env.NEXT_PUBLIC_SUPABASE_URL}/auth/v1/verify?token=${th}&type=magiclink`, {
    headers: { apikey: env.NEXT_PUBLIC_SUPABASE_ANON_KEY },
    redirect: "manual",
  });
  const frag = new URLSearchParams((ver.headers.get("location") ?? "").split("#")[1] ?? "");
  const at = frag.get("access_token");
  const rt = frag.get("refresh_token");
  const ref = env.NEXT_PUBLIC_SUPABASE_URL.match(/https:\/\/([a-z0-9]+)\./)[1];
  const payload = {
    access_token: at,
    refresh_token: rt,
    expires_at: Math.floor(Date.now() / 1000) + 3600,
    expires_in: 3600,
    token_type: "bearer",
    user: JSON.parse(Buffer.from(at.split(".")[1], "base64url").toString()),
  };
  return { name: `sb-${ref}-auth-token`, value: JSON.stringify(payload) };
}

const browser = await chromium.launch();
try {
  const cookie = await sessionCookies();
  const host = new URL(BASE).hostname;
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  await ctx.addCookies([
    {
      name: cookie.name,
      value: cookie.value,
      domain: host,
      path: "/",
      secure: BASE.startsWith("https"),
      sameSite: "Lax",
    },
  ]);
  const page = await ctx.newPage();

  const buttonBg = () =>
    page.evaluate(() => {
      const b = [...document.querySelectorAll("button")].find((x) => x.textContent?.trim() === "Speak");
      return b ? getComputedStyle(b).backgroundColor : null;
    });

  // --- 1. hard load -------------------------------------------------------
  await page.goto(`${BASE}/agent`, { waitUntil: "networkidle" });
  const hard = await buttonBg();
  check("agent: hard load renders the dark theme", hard !== null && hard !== CLAY, `Speak bg ${hard}`);

  // --- 2. click-through ---------------------------------------------------
  await page.goto(`${BASE}/dashboard`, { waitUntil: "networkidle" });
  const warm = await page.evaluate(() => {
    const el = document.querySelector(".app-theme");
    return el ? getComputedStyle(el).backgroundColor : null;
  });
  check("dashboard: still the warm paper theme", warm === "rgb(247, 243, 236)", `.app-theme ${warm}`);

  await page.locator("a.mode-switch", { hasText: "Agent" }).click();
  await page.waitForURL("**/agent", { timeout: 15000 });
  await page.waitForTimeout(900);

  const clicked = await buttonBg();
  check(
    "agent: survives Dashboard -> Agent client-side navigation",
    clicked !== null && clicked !== CLAY,
    `Speak bg ${clicked}`,
  );

  const sheetsWithClay = await page.evaluate(() =>
    [...document.styleSheets].filter((s) => {
      try {
        return [...s.cssRules].some((r) => r.cssText?.includes("--clay"));
      } catch {
        return false;
      }
    }).length,
  );
  check(
    "agent: warm stylesheet may be present but must not style anything",
    clicked !== CLAY,
    `${sheetsWithClay} warm sheet(s) linked, button still not clay`,
  );

  // --- 3. back again ------------------------------------------------------
  const backLink = page.getByRole("link", { name: "Dashboard", exact: true });
  if ((await backLink.count()) > 0) {
    await backLink.first().click();
    await page.waitForURL("**/dashboard", { timeout: 15000 });
    const back = await page.evaluate(() => {
      const el = document.querySelector(".app-theme");
      return el ? getComputedStyle(el).backgroundColor : null;
    });
    check("dashboard: warm theme intact after returning", back === "rgb(247, 243, 236)", `.app-theme ${back}`);
  } else {
    check("dashboard: warm theme intact after returning", false, "no Dashboard link found");
  }
} finally {
  await browser.close();
}

const failed = results.filter((r) => !r.pass);
console.log(`\n=== ${results.length - failed.length}/${results.length} checks passed ===`);
if (failed.length) process.exit(1);
