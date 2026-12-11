/**
 * Probes the Gemini API with the configured key and settles the model IDs.
 *
 * Answers three questions the code currently only guesses at:
 *   1. Does the key authenticate at all?
 *   2. Which image / text models can THIS key actually use?
 *   3. Do the configured GEMINI_IMAGE_MODEL / GEMINI_TEXT_MODEL work for real?
 *
 * Never prints the key. Only prints model IDs and upstream status codes.
 *
 * Run: npx tsx scripts/probe-gemini.mts
 */
import { readFileSync, existsSync } from "node:fs";

function loadEnv(path: string): Record<string, string> {
  if (!existsSync(path)) return {};
  return Object.fromEntries(
    readFileSync(path, "utf8")
      .split("\n")
      .filter((l) => l && !l.startsWith("#") && l.includes("="))
      .map((l) => [l.slice(0, l.indexOf("=")).trim(), l.slice(l.indexOf("=") + 1).trim()]),
  );
}

const env = loadEnv(new URL("../.env.local", import.meta.url).pathname);
const KEY = (process.env.GEMINI_API_KEY ?? env.GEMINI_API_KEY ?? "").trim();

const IMAGE_MODEL = env.GEMINI_IMAGE_MODEL || "gemini-3.1-flash-image";
const TEXT_MODEL = env.GEMINI_TEXT_MODEL || "gemini-3-pro-preview";
const ROOT = "https://generativelanguage.googleapis.com/v1beta";

const results: { name: string; pass: boolean; detail: string }[] = [];
const check = (name: string, pass: boolean, detail = "") => {
  results.push({ name, pass, detail });
  console.log(`${pass ? "PASS" : "FAIL"}  ${name}${detail ? ` — ${detail}` : ""}`);
};

if (!KEY || KEY.length < 10 || /DUMMY|PLACEHOLDER|TEST_ONLY/i.test(KEY)) {
  console.error("No usable GEMINI_API_KEY found (missing, too short, or a known placeholder).");
  console.error("Add it to .env.local as:  GEMINI_API_KEY=<your key>");
  process.exit(2);
}

console.log(`\n=== Gemini key probe ===`);
console.log(`key shape: ${KEY.slice(0, 4)}…${KEY.slice(-3)} (${KEY.length} chars)\n`);

// --- 1. Authenticate + enumerate models ------------------------------------
let availableModels: string[] = [];
try {
  const res = await fetch(`${ROOT}/models?pageSize=200`, {
    headers: { "x-goog-api-key": KEY },
  });

  if (!res.ok) {
    const body = await res.text();
    // Upstream errors can echo request details; report status only.
    check("key: authenticates against Generative Language API", false, `HTTP ${res.status}`);
    console.log(`\n  Upstream said: ${res.status} ${JSON.stringify(body.slice(0, 200))}`);
    console.log("  → 400/403 usually means the key is invalid, restricted, or the API is not enabled for the project.");
    process.exit(1);
  }

  const data = await res.json();
  availableModels = (data.models ?? []).map((m: { name: string }) => String(m.name).replace(/^models\//, ""));
  check("key: authenticates against Generative Language API", true, `${availableModels.length} models visible`);
} catch (err) {
  check("key: authenticates against Generative Language API", false, (err as Error).message.slice(0, 80));
  process.exit(1);
}

const imageModels = availableModels.filter((m) => /image/i.test(m));
const textModels = availableModels.filter((m) => !/image|embedding|aqa|tts|veo/i.test(m));

console.log(`\n  image-capable models (${imageModels.length}):`);
for (const m of imageModels) console.log(`    • ${m}`);
console.log(`\n  text models (${textModels.length}, showing 12):`);
for (const m of textModels.slice(0, 12)) console.log(`    • ${m}`);
if (textModels.length > 12) console.log(`    … ${textModels.length - 12} more`);

// --- 2. Configured models exist? ------------------------------------------
const configuredImageOk = availableModels.includes(IMAGE_MODEL);
const configuredTextOk = availableModels.includes(TEXT_MODEL);

check(`configured image model is available (${IMAGE_MODEL})`, configuredImageOk, configuredImageOk ? "" : "NOT in list — override GEMINI_IMAGE_MODEL");
check(`configured text model is available (${TEXT_MODEL})`, configuredTextOk, configuredTextOk ? "" : "NOT in list — override GEMINI_TEXT_MODEL");

// --- 3. Real text generation ----------------------------------------------
const textTarget = configuredTextOk ? TEXT_MODEL : textModels.find((m) => /flash|pro/.test(m));
if (textTarget) {
  const res = await fetch(`${ROOT}/models/${textTarget}:generateContent`, {
    method: "POST",
    headers: { "x-goog-api-key": KEY, "content-type": "application/json" },
    body: JSON.stringify({
      contents: [{ role: "user", parts: [{ text: 'Reply with exactly this JSON: {"ok":true}' }] }],
      generationConfig: { responseMimeType: "application/json", temperature: 0 },
    }),
  });
  const idx = results.length;
  if (!res.ok) {
    check(`text: real generation works (${textTarget})`, false, `HTTP ${res.status}`);
  } else {
    const data = await res.json();
    const text = data.candidates?.[0]?.content?.parts?.map((p: { text?: string }) => p.text ?? "").join("") ?? "";
    check(
      `text: real generation works (${textTarget})`,
      text.length > 0,
      text.slice(0, 60),
    );
    if (textTarget !== TEXT_MODEL && results[idx]?.pass) {
      console.log(`\n  → ACTION: set GEMINI_TEXT_MODEL=${textTarget} in .env.local`);
    }
  }
} else {
  check("text: a usable text model exists", false, "none found");
}

// --- 4. Real image generation ---------------------------------------------
const imageTarget = configuredImageOk ? IMAGE_MODEL : imageModels[0];
if (imageTarget) {
  const res = await fetch(`${ROOT}/models/${imageTarget}:generateContent`, {
    method: "POST",
    headers: { "x-goog-api-key": KEY, "content-type": "application/json" },
    body: JSON.stringify({
      contents: [{ role: "user", parts: [{ text: "A plain light-grey studio backdrop, empty, soft shadow." }] }],
      generationConfig: { responseModalities: ["IMAGE"] },
    }),
  });
  const idx = results.length;
  if (!res.ok) {
    check(`image: real generation works (${imageTarget})`, false, `HTTP ${res.status}`);
  } else {
    const data = await res.json();
    const parts = data.candidates?.[0]?.content?.parts ?? [];
    const b64 = parts.map((p: { inlineData?: { data: string } }) => p.inlineData?.data ?? "").join("");
    check(
      `image: real generation works (${imageTarget})`,
      b64.length > 100,
      b64 ? `~${Math.round((b64.length * 3) / 4 / 1024)} KB image returned` : "no inlineData",
    );
    if (imageTarget !== IMAGE_MODEL && results[idx]?.pass) {
      console.log(`\n  → ACTION: set GEMINI_IMAGE_MODEL=${imageTarget} in .env.local`);
    }
  }
} else {
  check("image: a usable image model exists", false, "none found — the key may not have image access");
}

const failed = results.filter((r) => !r.pass);
console.log(`\n=== ${results.length - failed.length}/${results.length} checks passed ===\n`);
process.exit(failed.length ? 1 : 0);
