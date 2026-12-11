import { NextResponse } from "next/server";

import { publicAuthConfig } from "@/lib/auth/public-config";

export const dynamic = "force-dynamic";

/**
 * Public auth capabilities, for the mobile client and the login screen.
 *
 * Returns flags and the demo account's email ONLY — never its password, never a
 * key or token. scripts/verify-auth.mjs asserts the response carries no secret
 * material.
 */
export async function GET() {
  return NextResponse.json(publicAuthConfig(), {
    headers: { "cache-control": "no-store" },
  });
}
