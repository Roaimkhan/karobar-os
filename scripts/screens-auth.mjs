import { chromium } from "playwright";
const BASE = "http://localhost:3000";
const browser = await chromium.launch();
const ctx = await browser.newContext({ viewport: { width: 1200, height: 900 }, deviceScaleFactor: 2 });
const page = await ctx.newPage();
const errors = [];
page.on("console", (m) => m.type() === "error" && errors.push(m.text().slice(0, 140)));
page.on("pageerror", (e) => errors.push("pageerror: " + e.message.slice(0, 140)));

await page.goto(`${BASE}/login`, { waitUntil: "networkidle" });
await page.screenshot({ path: "screens/auth-01-login.png", fullPage: true });

// Demo merchant button -> should land on the dashboard with a store already there
await page.getByRole("button", { name: /Demo Merchant/i }).click();
await page.waitForURL(/\/dashboard/, { timeout: 60_000 });
await page.waitForLoadState("networkidle");
await page.waitForTimeout(600);
await page.screenshot({ path: "screens/auth-02-demo-dashboard.png", fullPage: true });

console.log("url:", page.url());
console.log("org heading:", await page.locator("h1").first().innerText());
console.log("store badge:", await page.locator(".badge.ok").first().innerText().catch(() => "none"));
console.log("console errors:", errors.length ? errors : "none");
await browser.close();
