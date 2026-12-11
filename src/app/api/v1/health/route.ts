import { NextResponse } from "next/server";

import { appBaseUrl, shopifyOAuthConfigured } from "@/lib/shopify/oauth";
import { tokenEncryptionKeyStatus } from "@/lib/crypto";

/**
 * Liveness probe. Unauthenticated by necessity, so it deliberately reports only
 * *whether* each integration is configured — never a value, key or token.
 *
 * Used by scripts/verify-phase0.mjs to confirm the service wired up.
 */
export async function GET(req: Request) {
  const gemini = Boolean((process.env.GEMINI_API_KEY ?? "").trim());

  // The redirect URI must match the Shopify app's allowed list byte-for-byte, and
  // it is the single most common cause of "Unauthorized Access". Publishing the
  // exact value it will send turns a guess into a copy-paste. It is a public URL
  // by construction (Shopify redirects a browser to it) and reveals no secret.
  const redirectUri = `${appBaseUrl(
    req.url,
    req.headers.get("x-forwarded-host"),
    req.headers.get("x-forwarded-proto"),
    req.headers.get("host"),
  )}/api/v1/shopify/callback`;

  const keyStatus = tokenEncryptionKeyStatus();

  return NextResponse.json({
    status: "ok",
    version: process.env.APP_VERSION ?? "dev",
    ai_text_provider: gemini ? "gemini" : "local",
    checks: {
      supabase_env:
        process.env.NEXT_PUBLIC_SUPABASE_URL && process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY
          ? "ok"
          : "missing",
      service_role: process.env.SUPABASE_SERVICE_ROLE_KEY ? "ok" : "missing",
      // Reports the same check the encryptor uses, plus WHICH variable resolved,
      // because "unset" and "set but malformed" need different fixes.
      token_encryption_key: keyStatus.ok ? "ok" : keyStatus.problem,
      token_encryption_key_source: keyStatus.source,
      gemini_configured: gemini ? "ok" : "absent",
      shopify_oauth: shopifyOAuthConfigured() ? "ok" : "missing",
      shopify_redirect_uri: redirectUri,
      time: new Date().toISOString(),
    },
  });
}
