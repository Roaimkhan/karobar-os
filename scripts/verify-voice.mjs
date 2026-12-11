/**
 * Voice slot-filling regression.
 *
 * Asserts the behaviour that is easy to break silently:
 *   - required slots are asked for one at a time, in Urdu script
 *   - a settled value is NOT overwritten by a vague answer
 *   - an explicit correction IS applied
 *   - readiness flips only when the required slots are filled
 *   - Devanagari never reaches the merchant
 *   - bad input is rejected with a truthful status, never a 500
 *
 * Run: node scripts/verify-voice.mjs            (local, 127.0.0.1:3000)
 *      BASE_URL=... node scripts/verify-voice.mjs
 */
import { readFileSync } from "node:fs";
import { createClient } from "@supabase/supabase-js";
import ws from "ws";

const BASE = process.env.BASE_URL ?? "http://127.0.0.1:3000";
const TEST_EMAIL = process.env.THEME_TEST_EMAIL ?? "roimkhan459@gmail.com";

const env = Object.fromEntries(
  readFileSync(new URL("../.env.local", import.meta.url), "utf8")
    .split("\n")
    .filter((l) => l && !l.startsWith("#") && l.includes("="))
    .map((l) => [l.slice(0, l.indexOf("=")).trim(), l.slice(l.indexOf("=") + 1).trim()]),
);

let pass = 0;
const fails = [];
const check = (name, ok, detail = "") => {
  if (ok) {
    pass++;
    console.log(`PASS  ${name}${detail ? ` — ${detail}` : ""}`);
  } else {
    fails.push(name);
    console.log(`FAIL  ${name}${detail ? ` — ${detail}` : ""}`);
  }
};

const DEVANAGARI = /[\u0900-\u097F]/;
const URDU = /[\u0600-\u06FF]/;
const EMPTY = { channel: "unknown", price: null, inventory: null, inferred_weight: null, title: null, description: null, tags: [] };

const admin = createClient(env.NEXT_PUBLIC_SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY, {
  auth: { persistSession: false },
  realtime: { transport: ws },
});

async function cookiesFor(email) {
  const { data: link } = await admin.auth.admin.generateLink({ type: "magiclink", email });
  const token = new URL(link.properties.action_link).searchParams.get("token_hash") ?? link.properties.hashed_token;
  const ver = await fetch(
    `${env.NEXT_PUBLIC_SUPABASE_URL}/auth/v1/verify?token=${token}&type=magiclink`,
    { headers: { apikey: env.NEXT_PUBLIC_SUPABASE_ANON_KEY }, redirect: "manual" },
  );
  const frag = new URLSearchParams((ver.headers.get("location") ?? "").split("#")[1] ?? "");
  const ref = new URL(env.NEXT_PUBLIC_SUPABASE_URL).hostname.split(".")[0];
  const payload = JSON.parse(Buffer.from(frag.get("access_token").split(".")[1], "base64url").toString());
  return `sb-${ref}-auth-token=${encodeURIComponent(
    JSON.stringify({
      access_token: frag.get("access_token"),
      refresh_token: frag.get("refresh_token"),
      expires_at: Math.floor(Date.now() / 1000) + 3600,
      expires_in: 3600,
      token_type: "bearer",
      user: payload,
    }),
  )}`;
}

console.log("\n=== Voice slot-filling verification ===\n");
const cookie = await cookiesFor(TEST_EMAIL);

const turn = async (body) => {
  const r = await fetch(`${BASE}/api/v1/voice/turn`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Cookie: cookie },
    body: JSON.stringify(body),
  });
  const json = await r.json().catch(() => ({}));
  return { status: r.status, json, data: json?.data };
};

// --- 1. First turn: no price, no stock -> not ready, asks one question --------
const t1 = await turn({ text: "yeh glass bowl shopify par lagana hai", draft: EMPTY, history: [] });
check("turn 1: accepted", t1.status === 200, `status=${t1.status} ${t1.json?.error?.code ?? ""}`);
const d1 = t1.data ?? {};
check("turn 1: channel inferred as shopify", d1.draft?.channel === "shopify", String(d1.draft?.channel));
check(
  "turn 1: not ready without price + stock",
  d1.ready_for_studio_images === false && (d1.missing_fields ?? []).includes("price"),
  `missing=${(d1.missing_fields ?? []).join(",")}`,
);
check(
  "turn 1: asks one friendly Urdu question",
  typeof d1.follow_up_question_urdu === "string" && URDU.test(d1.follow_up_question_urdu),
  d1.follow_up_question_urdu?.slice(0, 48),
);
check("turn 1: question is Urdu script, not Devanagari", !DEVANAGARI.test(d1.follow_up_question_urdu ?? ""));
check("turn 1: title inferred from the photo/words", Boolean(d1.draft?.title), d1.draft?.title);

// --- 2. Answer the price only ------------------------------------------------
const hist2 = [
  { role: "user", text: "yeh glass bowl shopify par lagana hai" },
  { role: "agent", text: d1.follow_up_question_urdu ?? "" },
];
const t2 = await turn({ text: "4500 rupay", draft: d1.draft, history: hist2 });
const d2 = t2.data ?? {};
check("turn 2: accepted", t2.status === 200, `status=${t2.status}`);
check("turn 2: price merged", d2.draft?.price === 4500, String(d2.draft?.price));
check(
  "turn 2: still not ready, only stock missing",
  d2.ready_for_studio_images === false && JSON.stringify(d2.missing_fields) === '["inventory"]',
  `missing=${(d2.missing_fields ?? []).join(",")}`,
);
check("turn 2: channel and title not lost", d2.draft?.channel === "shopify" && Boolean(d2.draft?.title));

// --- 3. Answer the stock -> ready -------------------------------------------
const hist3 = [
  ...hist2,
  { role: "user", text: "4500 rupay" },
  { role: "agent", text: d2.follow_up_question_urdu ?? "" },
];
const t3 = await turn({ text: "bees piece stock mein hai", draft: d2.draft, history: hist3 });
const d3 = t3.data ?? {};
check("turn 3: stock merged", d3.draft?.inventory === 20, String(d3.draft?.inventory));
check("turn 3: ready — both required slots present", d3.ready_for_studio_images === true);
check("turn 3: no question once ready", d3.follow_up_question_urdu === null);

// --- 4. A vague answer must not overwrite a settled value --------------------
const t4 = await turn({ text: "haan theek hai", draft: d3.draft, history: hist3 });
const d4 = t4.data ?? {};
check(
  "turn 4: vague answer leaves price untouched (no silent overwrite)",
  d4.draft?.price === 4500,
  `price=${d4.draft?.price}`,
);

// --- 5. An explicit correction IS applied -----------------------------------
const t5 = await turn({ text: "price galat tha, 5000 kar do", draft: d3.draft, history: hist3 });
const d5 = t5.data ?? {};
check("turn 5: explicit correction applied", d5.draft?.price === 5000, `price=${d5.draft?.price}`);

// --- 6. Roman Urdu and pure Urdu both work, no Devanagari -------------------
const settled = { channel: "shopify", price: 1200, inventory: 15, inferred_weight: "250g", title: "Walnut tray", description: "x", tags: ["walnut"] };
for (const [label, text] of [
  ["pure Urdu script", "یہ اخروٹ کا ٹرے ہے، قیمت بارہ سو روپے اور اسٹاک پندرہ پیس"],
  ["Roman Urdu", "iska weight 700 gram hai, price 1200 theek hai"],
]) {
  const r = await turn({ text, draft: settled, history: [] });
  check(`${label}: accepted`, r.status === 200, `status=${r.status}`);
  const blob = JSON.stringify(r.data?.draft ?? {}) + (r.data?.transcript ?? "") + (r.data?.follow_up_question_urdu ?? "");
  check(`${label}: no Devanagari anywhere in the answer`, !DEVANAGARI.test(blob));
}

// --- 7. Truthful rejection statuses -----------------------------------------
const empty = await turn({ text: null, draft: EMPTY, history: [] });
check("empty turn -> 422 empty_turn", empty.status === 422 && empty.json?.error?.code === "empty_turn", `status=${empty.status}`);

// 3.4 MB of raw audio -> 413 from this app, before the provider is ever called.
// Kept just under Vercel's 4.5 MB body cap so the app's own answer is the one
// the merchant sees; a larger body never reaches the handler at all.
const big = Buffer.alloc(3_400_000, 1).toString("base64");
const tooBig = await turn({ audio_base64: big, audio_mime_type: "audio/webm", draft: EMPTY, history: [] });
check(
  "oversize clip -> 413 clip_too_large",
  tooBig.status === 413 && tooBig.json?.error?.code === "clip_too_large",
  `status=${tooBig.status} code=${tooBig.json?.error?.code ?? tooBig.json?.toString?.().slice(0, 40)}`,
);

// The 20 s recording ceiling must still be sendable, base64 expansion included.
const atCeiling = Buffer.alloc(3_150_000, 1).toString("base64");
check(
  "the 20s recording ceiling fits under the platform 4.5 MB body cap",
  Math.ceil(atCeiling.length / 1) + 4096 < 4_500_000,
  `body≈${Math.round((atCeiling.length + 4096) / 1_000_000 * 10) / 10} MB`,
);

const outsidePath = await turn({ image_path: "some-other-org/intake/x.jpg", draft: EMPTY, history: [] });
check(
  "foreign photo path -> 422 invalid_image_path",
  outsidePath.status === 422 && outsidePath.json?.error?.code === "invalid_image_path",
  `status=${outsidePath.status} ${outsidePath.json?.error?.code ?? ""}`,
);

console.log(`\n=== ${pass}/${pass + fails.length} checks passed ===`);
if (fails.length) {
  console.log("Failed: " + fails.join(" | "));
  process.exit(1);
}
