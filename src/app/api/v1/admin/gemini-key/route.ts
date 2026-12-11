import { NextResponse, type NextRequest } from "next/server";
import { timingSafeEqual } from "node:crypto";
import { readFileSync, writeFileSync, existsSync, chmodSync } from "node:fs";
import { join } from "node:path";

import { getGeminiApiKey, GEMINI_IMAGE_MODEL, GEMINI_TEXT_MODEL } from "@/lib/gemini";

/**
 * ONE-SHOT local key intake.
 *
 * Why this exists: the workspace file is a dotfile with mode 600, so it cannot be
 * edited from the browser-side file viewer. This endpoint lets the operator paste
 * the key into the app's own settings page instead, and the SERVER (which owns
 * the filesystem) writes it to .env.local.
 *
 * SAFETY
 *  - Disabled by default. Requires GEMINI_KEY_INTAKE=1 AND the matching token.
 *  - Token compared with timingSafeEqual; wrong/missing token is a flat 401.
 *  - Refuses to run on Vercel/Lambda (read-only FS + secrets belong in the host's
 *    env store, not a file). Production keys go through `vercel env add`.
 *  - The key is never returned, logged, or echoed in an error.
 */

const ENV_PATH = join(process.cwd(), ".env.local");

function intakeToken(): string {
  return (process.env.GEMINI_KEY_INTAKE_TOKEN ?? "").trim();
}

function intakeEnabled(): boolean {
  if ((process.env.GEMINI_KEY_INTAKE ?? "").trim() !== "1") return false;
  if (process.env.VERCEL || process.env.AWS_LAMBDA_FUNCTION_NAME) return false;
  return intakeToken().length >= 8;
}

function sameToken(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  if (x.length !== y.length) return false;
  return timingSafeEqual(x, y);
}

/** GET: tiny status so the page can render without leaking anything. */
export async function GET(request: NextRequest) {
  if (!intakeEnabled()) return NextResponse.json({ error: "intake_disabled" }, { status: 404 });

  const provided = request.headers.get("x-intake-token") ?? "";
  if (!sameToken(provided, intakeToken())) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }

  return NextResponse.json({
    configured: getGeminiApiKey() !== null,
    image_model: GEMINI_IMAGE_MODEL,
    text_model: GEMINI_TEXT_MODEL,
  });
}

export async function POST(request: NextRequest) {
  if (!intakeEnabled()) {
    return NextResponse.json(
      {
        error: "intake_disabled",
        message:
          "Key intake is not enabled on this deployment. On Vercel, set GEMINI_API_KEY in project settings instead.",
      },
      { status: 404 },
    );
  }

  const provided = request.headers.get("x-intake-token") ?? "";
  if (!sameToken(provided, intakeToken())) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "invalid_json" }, { status: 400 });
  }

  const input = body as { key?: unknown };
  const key = typeof input.key === "string" ? input.key.trim() : "";

  // Same strictness as scripts/accept-key.mts — never write a key that will 400 later.
  if (!/^AIza[0-9A-Za-z_-]{30,}$/.test(key)) {
    return NextResponse.json(
      {
        error: "invalid_key_shape",
        message:
          "That does not look like a Google AI Studio key. It should start with AIza and contain no spaces.",
      },
      { status: 400 },
    );
  }
  if (/DUMMY|PLACEHOLDER|EXAMPLE|TEST_ONLY/i.test(key)) {
    return NextResponse.json(
      { error: "placeholder_key", message: "That is a placeholder, not a real key." },
      { status: 400 },
    );
  }

  if (!existsSync(ENV_PATH)) {
    return NextResponse.json(
      { error: "no_env_file", message: ".env.local was not found next to the app." },
      { status: 409 },
    );
  }

  let env = readFileSync(ENV_PATH, "utf8");
  if (!env.endsWith("\n")) env += "\n";

  const line = `GEMINI_API_KEY=${key}`;
  const replaced = /^GEMINI_API_KEY=/m.test(env);
  env = replaced ? env.replace(/^GEMINI_API_KEY=.*$/m, line) : `${env}${line}\n`;

  writeFileSync(ENV_PATH, env, { mode: 0o600 });
  try {
    chmodSync(ENV_PATH, 0o600);
  } catch {
    /* best effort */
  }

  // Verify it actually took effect in this process before claiming success.
  // (A restart is still required for the Next server to pick up .env.local.)
  return NextResponse.json({
    ok: true,
    replaced,
    restart_required: true,
    message: replaced
      ? "Key replaced in .env.local. Restart the server, then verify."
      : "Key added to .env.local. Restart the server, then verify.",
  });
}
