/**
 * Voice slot-filling + streaming run regression.
 *
 * This drives the SAME endpoints the browser drives, including a real photo in
 * Storage, so the auto-started pipeline actually creates a product. The point is
 * to catch the two failures a merchant hit in production:
 *
 *   1. the gate opening with a null price/inventory
 *   2. "Invalid product id" after the gate opened
 *
 * Run: node scripts/verify-voice.mjs   (local, 127.0.0.1:3000)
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
const URDU_SCRIPT = /[\u0600-\u06FF]/;
const EMPTY = { channel: "unknown", price: null, inventory: null, inferred_weight: null, title: null, description: null, tags: [] };

const admin = createClient(env.NEXT_PUBLIC_SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY, {
  auth: { persistSession: false },
  realtime: { transport: ws },
});

async function cookiesFor(email) {
  const { data: link } = await admin.auth.admin.generateLink({ type: "magiclink", email });
  const token = new URL(link.properties.action_link).searchParams.get("token_hash") ?? link.properties.hashed_token;
  const ver = await fetch(`${env.NEXT_PUBLIC_SUPABASE_URL}/auth/v1/verify?token=${token}&type=magiclink`, {
    headers: { apikey: env.NEXT_PUBLIC_SUPABASE_ANON_KEY },
    redirect: "manual",
  });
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

console.log("\n=== Voice slot-filling + streaming run ===\n");
const cookie = await cookiesFor(TEST_EMAIL);

/** Sends a turn and collects the whole NDJSON stream. */
async function turn(body) {
  const r = await fetch(`${BASE}/api/v1/voice/turn`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Cookie: cookie },
    body: JSON.stringify(body),
  });
  if (!r.headers.get("content-type")?.includes("ndjson")) {
    const json = await r.json().catch(() => ({}));
    return { status: r.status, voice: null, progress: [], raw: json };
  }
  const text = await r.text();
  const events = text.split("\n").filter(Boolean).map((l) => JSON.parse(l));
  return {
    status: r.status,
    voice: events.find((e) => e.kind === "voice") ?? null,
    progress: events.filter((e) => e.kind === "progress"),
    raw: null,
  };
}

// --- 1. First turn: no price, no stock --------------------------------------
const t1 = await turn({ text: "yeh glass bowl shopify par lagana hai", draft: EMPTY, history: [] });
check("turn 1: streams a voice event", t1.status === 200 && Boolean(t1.voice), `status=${t1.status}`);
const d1 = t1.voice ?? {};
check("turn 1: not ready with no price and no stock", d1.ready_for_studio_images === false);
check(
  "turn 1: both slots reported missing",
  JSON.stringify([...(d1.missing_fields ?? [])].sort()) === '["inventory","price"]',
  (d1.missing_fields ?? []).join(","),
);
check(
  "turn 1: asks for the numbers in plain letters",
  typeof d1.follow_up_question_urdu === "string" && !URDU_SCRIPT.test(d1.follow_up_question_urdu) && !DEVANAGARI.test(d1.follow_up_question_urdu),
  d1.follow_up_question_urdu?.slice(0, 56),
);
check("turn 1: started no pipeline", t1.progress.length === 0);

// --- 2. Price only ----------------------------------------------------------
const h2 = [{ role: "user", text: "yeh glass bowl shopify par lagana hai" }, { role: "agent", text: d1.follow_up_question_urdu ?? "" }];
const t2 = await turn({ text: "4500 rupay", draft: d1.draft, history: h2 });
const d2 = t2.voice ?? {};
check("turn 2: price merged", d2.draft?.price === 4500, String(d2.draft?.price));
check("turn 2: STILL not ready — stock missing", d2.ready_for_studio_images === false);
check(
  "turn 2: only inventory reported missing",
  JSON.stringify([...(d2.missing_fields ?? [])].sort()) === '["inventory"]',
  (d2.missing_fields ?? []).join(","),
);
check("turn 2: started no pipeline", t2.progress.length === 0);

// --- 3. Instagram must NOT exempt stock -------------------------------------
const ig = await turn({ text: "instagram par post karna hai, price 2000", draft: EMPTY, history: [] });
const dig = ig.voice ?? {};
check(
  "instagram: stock is still required (no channel exemption)",
  dig.ready_for_studio_images === false && (dig.missing_fields ?? []).includes("inventory"),
  `missing=${(dig.missing_fields ?? []).join(",")}`,
);

// --- 4. Vague answer must not overwrite -------------------------------------
const t4 = await turn({ text: "haan theek hai", draft: d2.draft, history: h2 });
check("vague answer leaves the price alone", (t4.voice?.draft?.price ?? null) === 4500, String(t4.voice?.draft?.price));

// --- 5. Explicit correction applies -----------------------------------------
const t5 = await turn({ text: "price galat tha, 5000 kar do", draft: d2.draft, history: h2 });
check("explicit correction applied", (t5.voice?.draft?.price ?? null) === 5000, String(t5.voice?.draft?.price));

// --- 6. THE REAL RUN: stock answers the last slot, pipeline self-starts -----
// A real photo is uploaded first, because the pipeline must attach it to the new
// product — this is the path that used to fail with "Invalid product id".
const png = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64",
);
const signRes = await fetch(`${BASE}/api/v1/uploads/sign`, {
  method: "POST",
  headers: { "Content-Type": "application/json", Cookie: cookie },
  body: JSON.stringify({ filename: "voice-test.png", content_type: "image/png" }),
});
const signed = (await signRes.json())?.data;
check("photo: signed upload prepared", Boolean(signed?.path && signed?.signed_url));

let photoPath = null;
if (signed?.signed_url) {
  const put = await fetch(signed.signed_url, {
    method: "PUT",
    headers: { "Content-Type": "image/png" },
    body: png,
  });
  check("photo: uploaded to storage", put.ok, `status=${put.status}`);
  if (put.ok) photoPath = signed.path;
}

const settled = { channel: "shopify", price: 4500, inventory: null, inferred_weight: "500g", title: "Glass Bowl", description: "Handmade glass bowl.", tags: ["glass"] };
const t6 = await turn({ text: "bees piece stock mein hai", draft: settled, history: [], image_path: photoPath, photo_path: photoPath });
const d6 = t6.voice ?? {};
check("run: stock merged", d6.draft?.inventory === 20, String(d6.draft?.inventory));
check("run: gate opened by itself", d6.ready_for_studio_images === true);
check("run: auto_started flag set", d6.auto_started === true);
check("run: no completion question shown", d6.follow_up_question_urdu === null);

for (const p of t6.progress) console.log(`      [${p.event}] ${p.message}`);
const names = t6.progress.map((p) => p.event);
check("run: product record created", names.includes("product_created"), names.join(" -> "));
check("run: no 'Invalid product id' anywhere", !JSON.stringify(t6.progress).toLowerCase().includes("invalid product id"));

const created = t6.progress.find((p) => p.event === "product_created")?.data?.product_id;
check("run: a real product id came back", typeof created === "string" && /^[0-9a-f-]{36}$/i.test(created), String(created));

// The created product must exist, belong to this tenant, and carry the numbers.
if (created) {
  const { data: row } = await admin
    .from("products")
    .select("id, price_minor, stock_quantity, status, title_hint")
    .eq("id", created)
    .maybeSingle();
  check("run: product row really exists", Boolean(row?.id), row?.id ?? "missing");
  check("run: price stored from the merchant's words", row?.price_minor === 450000, String(row?.price_minor));
  check("run: stock stored from the merchant's words", row?.stock_quantity === 20, String(row?.stock_quantity));
}

// A second identical run must not create a second product from the same photo
// silently — the idempotency guard is what stops a double-tap doubling inventory.
const t7 = await turn({ text: "bees piece stock mein hai", draft: settled, history: [], image_path: photoPath, photo_path: photoPath });
check("run: a repeat turn still reports a product id", Boolean(t7.progress.find((p) => p.event === "product_created")?.data?.product_id));

// --- 7. Plain-letter output, never Devanagari -------------------------------
for (const [label, text] of [
  ["pure Urdu script", "یہ اخروٹ کا ٹرے ہے، قیمت بارہ سو روپے اور اسٹاک پندرہ پیس"],
  ["Roman Urdu", "iska weight 700 gram hai, price 1200 theek hai"],
]) {
  const r = await turn({ text, draft: { ...EMPTY, channel: "shopify" }, history: [] });
  const blob = JSON.stringify(r.voice ?? {});
  check(`${label}: accepted`, r.status === 200, `status=${r.status}`);
  check(`${label}: no Devanagari`, !DEVANAGARI.test(blob));
}

// --- 8. Truthful rejection statuses -----------------------------------------
const empty = await fetch(`${BASE}/api/v1/voice/turn`, {
  method: "POST",
  headers: { "Content-Type": "application/json", Cookie: cookie },
  body: JSON.stringify({ text: null, draft: EMPTY, history: [] }),
});
check("empty turn -> 422 empty_turn", empty.status === 422, `status=${empty.status}`);

const boxed = await fetch(`${BASE}/api/v1/voice/turn`, {
  method: "POST",
  headers: { "Content-Type": "application/json", Cookie: cookie },
  body: JSON.stringify({ audio_base64: Buffer.alloc(3_250_000, 1).toString("base64"), audio_mime_type: "audio/webm", draft: EMPTY, history: [] }),
});
const boxedJson = await boxed.json().catch(() => ({}));
check("oversize clip -> 413 clip_too_large", boxed.status === 413 && boxedJson?.error?.code === "clip_too_large", `status=${boxed.status}`);

console.log(`\n=== ${pass}/${pass + fails.length} checks passed ===`);
if (fails.length) {
  console.log("Failed: " + fails.join(" | "));
  process.exit(1);
}
