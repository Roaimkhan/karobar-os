import { NextResponse } from "next/server";

/**
 * Liveness probe. Unauthenticated by necessity, so it deliberately reports only
 * *whether* each integration is configured — never a value, key or token.
 *
 * Used by scripts/verify-phase0.mjs to confirm the service wired up.
 */
export async function GET() {
  const gemini = Boolean((process.env.GEMINI_API_KEY ?? "").trim());

  return NextResponse.json({
    status: "ok",
    version: process.env.APP_VERSION ?? "dev",
    shopify_mode: (process.env.SHOPIFY_MODE ?? "mock").toLowerCase(),
    ai_text_provider: gemini ? "gemini" : "local",
    checks: {
      supabase_env:
        process.env.NEXT_PUBLIC_SUPABASE_URL && process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY
          ? "ok"
          : "missing",
      service_role: process.env.SUPABASE_SERVICE_ROLE_KEY ? "ok" : "missing",
      token_encryption_key:
        process.env.TOKEN_ENCRYPTION_KEY || process.env.SHOPIFY_TOKEN_ENC_KEY ? "ok" : "missing",
      gemini_configured: gemini ? "ok" : "absent",
      time: new Date().toISOString(),
    },
  });
}
