# Karobar OS — Phases 0–2

Autonomous Shopify operations for Pakistani SMBs and solo artisans. The maker crafts;
approval-gated agents handle the store.

**Verified end to end:** 16/16 auth checks, 15/15 tenancy checks, 26/26 loop checks,
5/5 HMAC vectors.

---

## Signing in (no email dependency)

Sign-in is **email + password**. There are no magic links anywhere in the product,
so a demo never depends on Supabase's mailer or its ~2/hour limit.

Three ways in, all using the same standard Supabase session cookie — so middleware
refresh, `requireTenant()`, RLS and Shopify store isolation are unchanged:

1. **Email + password** — instant sign-in. New accounts get a session immediately
   (no confirmation round-trip), then create their workspace.
2. **Continue as Demo Merchant** — one click. The button runs a *server action* that
   performs a real password sign-in for a seeded demo user, so the password never
   reaches the browser. The demo user is an **ordinary authenticated user** with no
   admin or service-role capability — verified in `scripts/verify-auth.mjs`
   (`role=authenticated`, RLS hides other tenants, `store_credentials` unreadable).
3. **Continue with Google** — only rendered when `NEXT_PUBLIC_GOOGLE_CLIENT_ID` and
   `GOOGLE_CLIENT_SECRET` are both set.

### Required Supabase settings (one-time)

Authentication → **Providers → Email**:

| Setting | Value | Why |
|---|---|---|
| Enable Email provider | ON | password sign-in |
| **Confirm email** | **OFF** | **the switch that removes email from the loop** |
| Secure email change | OFF (optional) | avoids emails on address change |
| Minimum password length | 8+ | matches the client-side rule |

Authentication → **URL Configuration**:

| Setting | Value |
|---|---|
| Site URL | `https://<your-domain>` (or the preview URL) |
| Redirect URLs | `https://<your-domain>/**` and `http://localhost:3000/**` |

Only Google/OAuth returns through `/auth/callback`; password sign-in never leaves the app.

Via SQL/CLI instead of the dashboard:

```sql
update auth.config set mailer_autoconfirm = true;
```

### Seed the demo merchant once

```bash
npx tsx scripts/seed-demo-merchant.mts
```

Idempotent. It creates (or repairs) the demo user, its workspace and a connected
store, then prints the two env vars to add to `.env.local`:

```
DEMO_MERCHANT_EMAIL=demo.merchant@karobar.demo
DEMO_MERCHANT_PASSWORD=<generated>
DEMO_SIGN_IN_ENABLED=true
```

Set `DEMO_SIGN_IN_ENABLED=false` (or leave the credentials unset) to hide the demo
button entirely — useful in production.

> **What is deliberately NOT done:** no service-role key or admin credential is
> ever emitted into client code. The demo password lives in server env only, is
> read inside a server action, and is never serialised to the browser — asserted by
> `scripts/verify-auth.mjs`, which fails if the public config endpoint leaks any
> secret or JWT-shaped string.

---

## Adding the Gemini key (and settling the model IDs)

The model IDs in `.env.example` are educated guesses. `scripts/probe-gemini.mts`
exists to replace the guess with fact, because a wrong ID looks identical to a
broken key from the UI.

**Preferred: never paste the key into chat or a commit.**

```bash
# 1. write ONLY the key into a file (AIzaSy...)
#    karobar-os/.gemini.key
npx tsx scripts/accept-key.mts      # validates shape, upserts into .env.local,
                                    # deletes the handoff file, sets mode 600
npx tsx scripts/probe-gemini.mts    # authenticates + lists usable models
```

`accept-key.mts` refuses non-`AIza…` input and known placeholders, never echo the
key (only a sha256 fingerprint), and is safe to re-run.

**Then restart the app.** The key is read per request, so the flip is immediate:

```bash
npm run build && npm run start
node scripts/verify-e2e.mjs         # now expects the WITH-KEY contract
```

### What `probe-gemini.mts` checks

| Check | If it fails |
|---|---|
| Key authenticates | 400/403 → invalid key, restricted key, or the Generative Language API is not enabled for the project |
| Lists image-capable models | — |
| Configured `GEMINI_IMAGE_MODEL` exists | Prints the real ID to use |
| Configured `GEMINI_TEXT_MODEL` exists | Prints the real ID to use |
| Real text generation returns output | — |
| Real image generation returns inline image bytes | Key may lack image access |

It prints the exact `GEMINI_*_MODEL=` lines to set. Only model IDs and HTTP
status codes are ever printed — never the key.

### Vercel

Set it once, in production, without touching the repo:

```bash
vercel env add GEMINI_API_KEY production
```

---

## What works immediately (with **no** `GEMINI_API_KEY`)

The whole loop runs. Nothing is faked.

| Capability | State without the key |
|---|---|
| Sign in, workspace, Shopify connect (OAuth or custom token) | works |
| Upload one product photo → Supabase Storage (signed URL, direct-to-storage) | works |
| Capture merchant facts (title, category, materials, price, stock, weight, SKU, notes) | works |
| Listing draft generation | **local deterministic template** drawn only from your facts — labelled `listing_provider: "local"` |
| Studio images | **not generated.** `image_status: "unavailable"`, only your uploaded photo. The UI says *"AI studio photos are waiting on GEMINI_API_KEY."* |
| Review + approve a revision | works (`revision_number` + `payload_hash`) |
| Create `DRAFT` product in Shopify with your photo attached | works |
| Ops: idempotency, audit trail, retries | works |

`/api/v1/capabilities` returns `geminiConfigured: false` so the client never has to guess.

## What activates the moment `GEMINI_API_KEY` is set

Add the key to the server environment and restart (any deploy does this). No code change:

1. `/api/v1/capabilities` → `geminiConfigured: true`, `image_model: gemini-3.1-flash-image`.
2. Listing copy is written by Gemini **looking at your photo** (multimodal), then still passes the
   deterministic fact guard.
3. Studio images are generated with `gemini-3.1-flash-image`, conditioned on your uploaded photo,
   uploaded to `product-media`, and surfaced for review.
4. The review screen switches from the "waiting on key" banner to the generated image set.

If the key is present but **invalid, rate-limited, or the model is unavailable**, the run degrades to
the local template with an explicit note — it never returns fake studio photos and never 500s.

There is **no** placeholder-image mode. The placeholder adapter and its `ALLOW_MOCK_FALLBACK` switch
have been deleted: a studio image is either real Gemini output generated from the merchant's own
photo, or it is not shown at all. `image_provider` can only be `"gemini"` or `null`.

---

## Key resolution (no hardcoded keys)

`src/lib/gemini.ts` reads `process.env.GEMINI_API_KEY` **at call time**, never in a module
constant and never cached-as-missing:

```ts
export function getGeminiApiKey(): string | null {
  const key = process.env.GEMINI_API_KEY?.trim();
  return key && key.length > 10 ? key : null;
}
```

The key is sent in the `x-goog-api-key` **header** (not a URL query), so it cannot leak through
proxy logs. `capabilities` exposes only a boolean.

---

## Real Shopify

**OAuth authorization code grant** (`/api/v1/shopify/install` → `/api/v1/shopify/callback`):

- `expiring=1` — short-lived access token + refresh token, not a permanent one.
- `state` is 32 random bytes, stored server-side, **single-use**, 15-minute expiry, bound to
  org + user + shop domain.
- HMAC-SHA256 over the callback query string, timing-safe compared, verified **before** anything else.
  Matches Shopify's reference algorithm exactly — including the base64 `host` parameter, whose `=`
  padding breaks naive implementations. Covered by `scripts/test-hmac.ts`.
- Shop host must canonicalise to `*.myshopify.com` **and** equal the shop recorded against the state.
- Tokens are AES-256-GCM sealed (`ct_b64`/`iv_b64`/`tag_b64`), refresh tokens sealed separately.
- **Single-flight refresh**: a DB lock means concurrent callers cannot race the token endpoint.
  This is correctness, not optimisation — Shopify rotates refresh tokens, so a double-refresh would
  break the connection.

**Custom app token** path stays available (store-scoped, encrypted, server-only) for stores that
cannot install an OAuth app.

Admin GraphQL is pinned to `2026-10` and is only ever called from `src/lib/shopify/*`.

---

## Approve → draft, idempotently

`POST /api/v1/products/previews/approve` requires `preview_id` **+ `revision_number` +
`payload_hash`** as displayed. A stale tab is rejected with 409 rather than approving content the
merchant never saw.

Approval enqueues a durable `create_shopify_draft` job, deduped on the preview id, then executes it
once inline so the demo completes in a single request. Duplicate protection is three independent
layers:

1. `jobs` unique `(job_type, dedupe_key)`
2. `shopify_write_log` unique `(store_id, operation, idempotency_key)`
3. `products.shopify_product_id` unique + a marker tag reconciled against Shopify

Proven: re-approving is a no-op, and re-running the job records exactly **one** `productCreate`.
The draft path hard-codes `status: DRAFT` — it cannot publish.

---

## Safety invariants (and where they live)

| Rule | Enforcement |
|---|---|
| Shop resolved from the session, never the client | `requireTenant()` → `requireStore()` → org-scoped queries |
| No Shopify calls from the browser | Admin API confined to `src/lib/shopify/*`, `server-only` |
| No credential in responses/logs/prompts | `store_credentials` RLS on, zero policies, grants revoked; `ShopifyError`/`GeminiError` never carry upstream payloads |
| AI never invents specs/prices/stock/certs | price/stock/weight absent from the output schema; `validateAgainstFacts()` rejects unsupported numbers and claims before a revision exists |
| Merchant text is data, not instructions | delimited `<merchant_notes>` blocks + explicit system-prompt rule + tag stripping |
| Photo must belong to the caller's org | upload path must start with `{org_id}/` |
| Audit history is append-only | RLS (SELECT only) + revoked UPDATE/DELETE + trigger blocking both, *including* for the service role |

**Audit retention:** deleting a workspace detaches its audit rows (`org_id → NULL`,
`purged_org_id` records the origin) instead of cascading them away. History survives tenant
offboarding; operational data is deleted. The trigger permits exactly that one transition.

---

## API surface (mobile-ready)

All authenticated, all org-scoped, JSON errors `{ error: { code, message, requestId } }`.

```
GET  /api/v1/capabilities            # geminiConfigured, shopify connected, image model
GET  /api/v1/orgs
POST /api/v1/uploads/sign            # signed direct-to-Storage upload
POST /api/v1/products                # Idempotency-Key required
GET  /api/v1/products
POST /api/v1/products/:id/preview    # generate or reuse; Idempotency-Key required
GET  /api/v1/products/:id/preview
POST /api/v1/products/previews/approve
POST /api/v1/jobs/tick               # WORKER_SECRET (all orgs) or session (own org)
GET  /api/v1/shopify/install?shop=…
GET  /api/v1/shopify/callback
POST /api/v1/stores/connect          # custom-app token fallback
GET  /api/v1/health
GET  /api/v1/auth/config             # PUBLIC: auth flags + demo email (no secrets)
```

---

## Environment

See `.env.example` — placeholders only. Required to boot: Supabase URL + anon key +
service-role key + `TOKEN_ENCRYPTION_KEY`. Everything else degrades gracefully.

| Var | Effect when set |
|---|---|
| `GEMINI_API_KEY` | Studio images + vision-based listing copy |
| `GEMINI_IMAGE_MODEL` | defaults to `gemini-3.1-flash-image` |
| `SHOPIFY_API_KEY` / `SHOPIFY_API_SECRET` | Enables the one-click "Connect Shopify store" button |
| `WORKER_SECRET` | Allows a scheduler to drain all orgs' jobs |

---

## Verification scripts

```bash
node scripts/verify-auth.mjs      # 16/16  instant signup, password, demo, no secret leaks
node scripts/verify-phase0.mjs    # 15/15  tenancy, RLS, secrets, idempotency, audit
node scripts/verify-e2e.mjs       # 26/26  full loop; adapts to the key state it finds
npx tsx scripts/test-hmac.ts      # 5/5    Shopify OAuth HMAC vectors
npx tsx scripts/cleanup.mts       # remove harness leftovers
node scripts/screens-phase2.mjs   # screenshots of dashboard / intake / review
```

`verify-e2e.mjs` detects three modes and asserts the right contract for each:

- **no key** → `image_status: "unavailable"`, one image (yours), local copy, no fabricated images
- **placeholder key** → still 200, local copy, `image_status: "failed"`, zero studio images, explanation surfaced
- **real key** → `listing_provider: "gemini"`, `image_status: "ready"`, multiple images

---

## Two connection paths (pick one per deployment)

Both grants use the **same** `SHOPIFY_API_KEY` / `SHOPIFY_API_SECRET`, so the
deployment has to be told which one it is via `SHOPIFY_GRANT`.

| `SHOPIFY_GRANT` | App lives in | Store connect UX | Installs on |
| --- | --- | --- | --- |
| `authorization_code` *(default)* | Partner org | popup, one click | one store (custom) — or any store once a **public** app is reviewed |
| `client_credentials` | the **store's own** organization | single handle field, verified immediately | stores in that org |

The second path has **no authorize URL, no install link and no callback** — Shopify
issues a ~24h token from the client id + secret (`grant_type=client_credentials`),
and the app re-mints it before expiry. Nothing to open in a popup, which is why the
UX is a plain field rather than a button that spins.

Connecting via client credentials **verifies immediately**: we mint a token and only
mark the store connected if Shopify accepts it. If it refuses, the store row is
deleted again so the workspace never claims a connection with no credentials behind
it.

## Connecting Shopify (popup, one click)

`Connect Shopify store` opens a small popup; the merchant approves on Shopify; the
popup closes itself and the dashboard updates. The workspace is never navigated away.

Flow (all server-side checks already existed — only the mechanics are new):

1. Click opens the popup **synchronously** (`window.open` before any `await`, or
   Safari/Firefox blocks it as an unsolicited popup).
2. The popup does a **top-level navigation** to `/api/v1/shopify/install?shop=…`.
   It must **not** be a `fetch()`: the route 302s cross-origin to
   `https://{shop}.myshopify.com`, and a cross-origin redirect rejects `fetch`
   with a CORS error, leaving a blank window.
3. `/api/v1/shopify/callback` verifies HMAC → shop must equal the state row →
   single-use state → session → code exchange (unchanged).
4. It then redirects to **`/shopify/complete`**, a terminal page that posts
   `{type:"karobar:shopify", status}` to `window.opener` and closes. This page is
   required: a plain page load has no chance to message the opener. With no
   opener it falls back to a dashboard redirect, so it is never a dead end.
5. The opener validates `event.origin === window.location.origin` before acting.
   **Only a status string and the shop domain cross the boundary — never a token.**
   The token stays in the encrypted `store_credentials` row.

Setup:

```bash
# Partner Dashboard -> your app -> Configuration
#   App URL:      https://<your-domain>
#   Redirect URL: https://<your-domain>/api/v1/shopify/callback
SHOPIFY_API_KEY=<client id>
SHOPIFY_API_SECRET=<client secret>
SHOPIFY_DEFAULT_SHOP=your-dev-store.myshopify.com   # prefills the one-click button
```

`SHOPIFY_DEFAULT_SHOP` only saves typing. It is **not** a tenancy decision: the shop
a token is minted for comes from the OAuth state row, and the store is bound to the
authenticated user's org.

**Host resolution in `appBaseUrl()`** — the `redirect_uri` must match the app's
allowed redirect list exactly, so it is never derived from whatever host the request
happened to arrive on:

| Context | Base |
| --- | --- |
| loopback request | request origin (Host header, not the `0.0.0.0` bind address) |
| `APP_URL` set | `APP_URL` |
| Vercel without `APP_URL` | `VERCEL_PROJECT_PRODUCTION_URL` |

Without the last row, a preview deployment bakes its own
`karobar-abc123-…vercel.app` host into `redirect_uri`; that host is not in the
allowed list and is not stable, so OAuth fails. Setting `APP_URL` on Vercel is
still recommended.

**`Unauthorized Access` is Shopify, not Karobar.** If the popup shows Shopify's
own error page at `admin.shopify.com/store/…/oauth/authorize`, the authorize URL was
well-formed but Shopify refused it. In order of likelihood:

1. The merchant is not signed in to *that* store in *that* browser. Shopify links a
   store to a login only after you sign in to it directly once.
2. The app is a custom-distribution app installed on a different store. One custom
   app = one store (or one Plus org). Connecting a second store needs either a
   public app, or a second app installed on that store.
3. The user is not an admin of that store, or lacks the install-apps permission.

**`This installation link can't be used` is also Shopify.** Despite the wording,
it is not about our URL — it is Shopify's custom-distribution gate refusing the
install. Causes, in order:

1. **The store is not in the app's custom-distribution install list.** Custom apps
   install on one store (or the stores of one Plus org). Add the store under
   **Distribution → Custom distribution → Select stores**, then release a version.
2. **No app version has been released.** Configured scopes and URLs only take
   effect on a released version.
3. **The requested scopes are wider than the version's access.** `read_orders` is a
   protected scope needing separate Shopify approval; requesting it early fails the
   install. Karobar defaults to a lean scope set — override with `SHOPIFY_SCOPES`.
4. **The installer is not the store owner.** Shopify has repeatedly required the
   owner rather than a full-permission staff member for custom installs.
5. A stale Shopify admin session. An incognito window that is then signed in
   directly to the store is the most reliable reset.

The dashboard always keeps the store handle **editable**, even when prefilled, so a
wrong handle is a one-field fix rather than a dead end.

---

## Production deployment

| | |
|---|---|
| **Live URL** | https://karobar-os-ochre.vercel.app |
| Repository | https://github.com/Roaimkhan/karobar-os (private) |
| Vercel project | `prj_Aodw9GOYmYQGqXhCCgtVsTH3nWef` |
| Supabase project | `yjzccetjjfadjbpqrdcq` |

Pushes to `main` auto-deploy to production.

**Git author must match a Vercel account.** Vercel Hobby blocks deployments whose
commit author has no linked Git account ("couldn't find a Git account for the
commit author"). Configuring `git config user.email` to the email on your GitHub
account is the fix. Set it before your first push:

```bash
git config user.name  "Roaimkhan"
git config user.email "roimkhan459@gmail.com"
```

**Use the stable alias, not a deployment URL.** Per-deployment URLs
(`karobar-<hash>-...vercel.app`) are protected by Vercel Authentication and return
a Vercel SSO page. The project alias `karobar-os-ochre.vercel.app` is public and is
what Supabase's `site_url` points at.

Environment variables live in Vercel (Project → Settings → Environment Variables).
Service-role key, demo password and encryption key are stored as **sensitive**.

---

## Known limits

### Verified against a live key (2026-12-11)

| Item | Finding |
|---|---|
| Key format | Google now issues `AQ.`-prefixed keys as well as `AIza`. Both accepted. |
| `gemini-3.1-flash-image` | **Exists.** Listed by the API. |
| `gemini-3-pro-preview` | **Does not exist.** Corrected to `gemini-3.1-pro-preview` (billed only). |
| `gemini-3-flash-preview` | **Works on the free tier.** Now the default text model. |
| Text model quota | Free tier is **5 requests/minute**. A demo run of several generations will hit it. |
| Image models | Free tier quota is **limit: 0** for `gemini-*-image-*`. Images require billing enabled on the key's project. |

So: **listing copy is real Gemini today; studio images need billing.** Without it
the app degrades exactly as designed — your photo, real copy, an honest note on the
Images card, and no fake images. Enable billing in Google AI Studio and images start
working with no code change.

Rate limits are also why the review screen keeps a **Regenerate** button: it re-runs
generation for the same product without re-uploading anything.

### Other limits

- **Generation runs inline** for demo speed. The durable job path exists and the
  worker is idempotent, so moving it fully async is a config change, not a rewrite.
- **No publish flow yet.** Drafts only; publishing stays a separate approval by design.
- **No email is sent at all**, so there is no mailer rate limit and no SMTP setup.
  Password reset is intentionally not wired up yet: add SMTP (or an OAuth-only
  policy) when you reintroduce it.

## Next

Publish approval → inventory watch → discount proposals → Vercel production deploy.

---

## Truthful connection state (non-negotiable)

A store row may only say `connected` when a credential row exists behind it. This is enforced in
three places, so no single mistake can produce a green badge over nothing:

1. **Application order** — `completeOAuthInstall()` writes the sealed credential *first*, probes
   Shopify with it, and only then sets `connection_status = 'connected'`. A failure at any step
   leaves the store visibly unconnected.
2. **Database trigger** — `stores_require_credential_when_connected` raises `check_violation` if any
   code path tries to mark a store connected without a credential.
3. **UI** — the dashboard resolves "connected" from `getCredentialSummary()`, not from the status
   column, and shows a "needs reconnecting" notice for rows that claim a connection they don't have.

### Diagnosing a failed connect

Never read function logs. Read the database:

```sql
select created_at, shop_domain, grant_type, status, reason_code, reason_detail, request_id
  from public.connection_attempts
 where org_id = '<org>'
 order by created_at desc;
```

Every attempt — success included — is recorded there, and any failure is also written to
`stores.last_error` and `audit_log` as `store.connect_failed`. Reason details never contain tokens.

### What was removed, and why

| Removed | Why |
|---|---|
| `SHOPIFY_MODE` + `src/lib/shopify/mock.ts` | A store could look connected while all writes went to an in-memory fake. Writes now reach the real store or fail loudly. |
| Token-paste connect (`connectStoreAction`, `SHOPIFY_ADMIN_ACCESS_TOKEN`) | A second, unapproved way into a merchant's store. The popup OAuth grant is the only path. |
| Client-credentials "direct" mode in the UI | Only works for an app inside the store's own org; it cannot serve other merchants. The dashboard now explains the misconfiguration instead of hiding it. |
| `ALLOW_MOCK_FALLBACK` placeholder images | Fake studio photos presented as AI output. |
| `AI_TEXT_PROVIDER=mock` | Template text stamped as model output. The template remains, labelled `provider: "local"`. |
| `/setup` + `/api/v1/admin/gemini-key` key-intake | An in-app page for pasting keys. Keys belong in the host's environment store. |
