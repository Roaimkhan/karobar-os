/**
 * Ingests a Gemini API key from a file into .env.local, safely and idempotently.
 *
 * Use this so the key never passes through a chat message:
 *   1. Create  karobar-os/.gemini.key  and paste ONLY the key into it.
 *   2. Run:    npx tsx scripts/accept-key.mts
 *   3. The script validates the shape, upserts GEMINI_API_KEY in .env.local,
 *      and deletes .gemini.key.
 *
 * It never echoes the key — only a masked fingerprint.
 */
import { existsSync, readFileSync, writeFileSync, unlinkSync, chmodSync } from "node:fs";
import { createHash } from "node:crypto";

const ROOT = new URL("../", import.meta.url).pathname;
// Accept several handoff filenames so any editor/viewer that refuses to show
// dotfiles still works. First one found wins.
const CANDIDATES = [`${ROOT}GEMINI-KEY-HERE.txt`, `${ROOT}.gemini.key`, `${ROOT}gemini.key`];
const KEY_FILE = CANDIDATES.find((f) => existsSync(f)) ?? CANDIDATES[0];
const ENV_FILE = `${ROOT}.env.local`;

if (!existsSync(KEY_FILE)) {
  console.error("No key file found. Expected one of:");
  for (const f of CANDIDATES) console.error(`  ${f}`);
  process.exit(2);
}

// Tolerant parse: the key may sit on its own line, after "KEY:", or as a full
// GEMINI_API_KEY=... line. Comments and blank lines are ignored.
const raw = readFileSync(KEY_FILE, "utf8");
const key = raw
  .split("\n")
  .map((l) => l.trim())
  .filter((l) => l && !l.startsWith("#"))
  .map((l) =>
    l
      .replace(/^GEMINI_API_KEY\s*=\s*/, "")
      .replace(/^KEY\s*:\s*/i, "")
      .replace(/^["']|["']$/g, "")
      .trim(),
  )
  .filter((l) => l.length > 0 && !/^paste-your/i.test(l))
  .join("");

// Google AI Studio keys look like AIzaSy... (39 chars). Be strict: a stray paste
// of extra text is a common failure and produces a confusing 400 at runtime.
const shapeOk = /^(AIza[0-9A-Za-z_-]{30,}|AQ\.[0-9A-Za-z_.-]{25,})$/.test(key);
if (!shapeOk) {
  console.error("That does not look like a Google AI Studio API key (expected AIza... , no spaces).");
  console.error(`Got ${key.length} chars, starts with "${key.slice(0, 4)}…".`);
  console.error(`Re-create ${KEY_FILE.split("/").pop()} containing only the key. Nothing was written.`);
  process.exit(1);
}
if (/DUMMY|PLACEHOLDER|EXAMPLE|TEST_ONLY/i.test(key)) {
  console.error("That is a placeholder, not a real key. Nothing was written.");
  process.exit(1);
}

const fingerprint = createHash("sha256").update(key).digest("hex").slice(0, 10);

let env = existsSync(ENV_FILE) ? readFileSync(ENV_FILE, "utf8") : "";
if (!env.endsWith("\n")) env += "\n";

const line = `GEMINI_API_KEY=${key}`;
if (/^GEMINI_API_KEY=/m.test(env)) {
  env = env.replace(/^GEMINI_API_KEY=.*$/m, line);
  console.log("replaced the existing GEMINI_API_KEY line in .env.local");
} else {
  env += `${line}\n`;
  console.log("appended GEMINI_API_KEY to .env.local");
}

writeFileSync(ENV_FILE, env, { mode: 0o600 });
try {
  chmodSync(ENV_FILE, 0o600);
} catch {
  /* best effort on non-POSIX */
}

// Remove the transitory key file so the secret exists in exactly one place.
unlinkSync(KEY_FILE);

console.log(`\nkey stored (sha256:${fingerprint}…, ${key.length} chars) — value never printed.`);
console.log(`${KEY_FILE.split("/").pop()} deleted; .env.local is mode 600.`);
console.log("\nNext:");
console.log("  npx tsx scripts/probe-gemini.mts   # verify the key + settle model IDs");
