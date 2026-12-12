import "server-only";

import { randomBytes } from "crypto";
import { adminClient } from "@/lib/supabase/admin";
import { AppError } from "@/lib/errors";
import { sealSecret } from "@/lib/crypto";

/**
 * Meta / Instagram Business Login OAuth.
 *
 * Flow (authorization code, no client secret in the browser):
 *   1. /api/instagram/connect writes a single-use state row bound to org + user
 *      and redirects to the Meta dialog.
 *   2. Meta returns to /api/instagram/callback with ?code&state.
 *   3. The code is exchanged server-side for a short-lived user token, which is
 *      exchanged again for a long-lived one (~60 days).
 *   4. /me/accounts gives the Facebook Pages; each page's
 *      instagram_business_account is the IG account we can publish for.
 *   5. The token is sealed with AES-256-GCM and the account is recorded.
 *
 * Nothing about the token is ever returned to the browser.
 */

const GRAPH = "https://graph.facebook.com";

/** Pinned: a version bump is a deliberate change, not an accident of "latest". */
export const META_GRAPH_VERSION =
  envFirst("INSTA_GRAPH_VERSION", "META_GRAPH_VERSION", "INSTAGRAM_GRAPH_VERSION") ?? "v21.0";

/**
 * The two login families Meta offers, and they are NOT interchangeable.
 *
 *  - "instagram": Instagram API with Instagram Login. Signs in with Instagram
 *    credentials, no Facebook Page needed, calls go to graph.instagram.com and
 *    every scope is prefixed `instagram_business_`.
 *  - "facebook": Instagram API with Facebook Login. Signs in with Facebook,
 *    reaches the account through a linked Page, calls go to graph.facebook.com
 *    with the `instagram_*` + `pages_*` scopes.
 *
 * Meta's rule is one family per app. Mixing them does not degrade gracefully: it
 * fails before the consent screen with "Invalid Scopes", which looks like a
 * credential problem and is not.
 */
export type InstagramLoginMode = "instagram" | "facebook" | "unified";

/**
 * Which setup this Meta app is on.
 *
 * Meta closed "API setup with Instagram login" to apps created after roughly
 * October 2026 and forces the new "API setup with Unified login" instead. That
 * setup is a different flow altogether:
 *
 *   login    facebook.com/dialog/oauth with a config_id, and NO scope parameter
 *            (the permissions live in the Facebook Login for Business
 *            configuration)
 *   token    a Business Integration System User token, usually non-expiring
 *   host     graph.facebook.com (not graph.instagram.com)
 *   account  discovered from /me/assigned_instagram_accounts, since /me is the
 *            system user, not the Instagram account
 *
 * Detection: the presence of a configuration id means Unified Login. That is the
 * only reliable signal available at runtime, and it is what the dashboard shows
 * on the "API setup with Unified login" page.
 */
export function instagramConfigId(): string | null {
  return envFirst("INSTA_CONFIG_ID", "INSTAGRAM_CONFIG_ID", "INSTA_LOGIN_CONFIG_ID");
}

export function instagramLoginMode(): InstagramLoginMode {
  const explicit = envFirst("INSTA_LOGIN_MODE", "INSTAGRAM_LOGIN_MODE");
  if (explicit === "unified" || explicit === "facebook" || explicit === "instagram") return explicit;
  // A configuration id only exists on Unified Login, so it wins over the default.
  if (instagramConfigId()) return "unified";
  // Otherwise Instagram Login: the pair the dashboard shows under "API setup with
  // Instagram login". Apps that predate the change still get it.
  return "instagram";
}

/**
 * Scopes for the ACTIVE login family. Read at call time, never frozen.
 *
 * Unified Login takes NO scope parameter at all — sending one is what produced
 * "Invalid Scopes" in the first place. Its permissions are declared in the
 * Facebook Login for Business configuration, so this returns an empty list there
 * and is only used for reporting.
 */
export function instagramScopes(mode: InstagramLoginMode = instagramLoginMode()): string[] {
  if (mode === "unified") return [];
  return mode === "instagram"
    ? ["instagram_business_basic", "instagram_business_content_publish"]
    : [
        "instagram_basic",
        "instagram_content_publish",
        "pages_show_list",
        "pages_read_engagement",
      ];
}

/**
 * Env aliases.
 *
 * The deployment labels these INSTA_APP_*; META_* stays supported so an existing
 * setup keeps working. First non-empty value wins, so either naming is correct
 * and no one has to rename a variable to get connected.
 */
function envFirst(...keys: string[]): string | null {
  for (const key of keys) {
    const value = process.env[key]?.trim();
    if (value) return value;
  }
  return null;
}

export function metaAppId(): string | null {
  return envFirst("INSTA_APP_ID", "META_APP_ID", "INSTAGRAM_APP_ID");
}

export function metaAppSecret(): string | null {
  return envFirst("INSTA_APP_SECRET", "META_APP_SECRET", "INSTAGRAM_APP_SECRET", "INSTA_APP_CLIENT_SECRET");
}

export function metaOAuthConfigured(): boolean {
  return Boolean(metaAppId() && metaAppSecret());
}

/**
 * Proves which kind of app id is configured, without a browser.
 *
 * Instagram Login rejects a Facebook app id at the authorize URL with
 * "Invalid Request: Request parameters are invalid: Invalid platform app" —
 * after the merchant has already left the app, with no clue which of the two
 * ids they copied. Asking the same host the login page uses turns that into a
 * diagnosis: a 200 means an Instagram app, a 400 platform-app error means the
 * Facebook app id from the top of the dashboard.
 *
 * Nothing here sends the secret.
 */
export async function probeInstagramAppId(): Promise<{
  ok: boolean;
  kind: 'instagram' | 'facebook' | 'unified' | 'unknown';
  detail: string;
}> {
  const id = metaAppId();
  if (!id) return { ok: false, kind: 'unknown', detail: 'INSTA_APP_ID is empty' };

  // Unified Login uses the ordinary Meta app id on facebook.com, so the
  // instagram.com probe would be meaningless (and misleading) there.
  if (instagramLoginMode() === 'unified') {
    const configId = instagramConfigId();
    return configId
      ? { ok: true, kind: 'unified', detail: `Unified Login with config_id ${configId}` }
      : { ok: false, kind: 'unified', detail: 'Unified Login selected but INSTA_CONFIG_ID is empty' };
  }

  try {
    const url = new URL('https://www.instagram.com/oauth/authorize');
    url.searchParams.set('client_id', id);
    url.searchParams.set('redirect_uri', metaRedirectUri());
    url.searchParams.set('response_type', 'code');
    url.searchParams.set('scope', instagramScopes('instagram').join(','));
    url.searchParams.set('state', 'probe');

    const res = await fetch(url.toString(), {
      redirect: 'manual',
      cache: 'no-store',
      signal: AbortSignal.timeout(15_000),
    });
    const body = (await res.text().catch(() => '')).slice(0, 600);

    if (res.status < 400 && !/invalid platform app/i.test(body)) {
      return { ok: true, kind: 'instagram', detail: `${id} is accepted by instagram.com/oauth/authorize` };
    }
    if (/invalid platform app/i.test(body)) {
      return {
        ok: false,
        kind: 'facebook',
        detail: `${id} is a Facebook app id, not an Instagram one`,
      };
    }
    if (/redirect_uri|redirect uri/i.test(body)) {
      // The id itself was fine; only the registered URI is wrong.
      return {
        ok: true,
        kind: 'instagram',
        detail: `app id accepted; the redirect URI is not registered yet (${metaRedirectUri()})`,
      };
    }
    return { ok: false, kind: 'unknown', detail: `HTTP ${res.status}: ${body.slice(0, 200)}` };
  } catch {
    return { ok: false, kind: 'unknown', detail: 'Could not reach instagram.com to verify the app id' };
  }
}

/**
 * The redirect URI must be byte-identical to the one registered in the Meta app,
 * otherwise Meta rejects the dialog. Explicit env wins; the fallbacks keep local
 * dev and the deployed alias working without extra setup.
 */
export function metaRedirectUri(): string {
  const explicit = envFirst("INSTA_REDIRECT_URI", "META_REDIRECT_URI", "INSTAGRAM_REDIRECT_URI");
  if (explicit) return explicit;
  const base =
    process.env.APP_URL?.trim() ||
    (process.env.VERCEL_PROJECT_PRODUCTION_URL
      ? `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}`
      : "http://localhost:3000");
  return `${base.replace(/\/+$/, "")}/api/instagram/callback`;
}

/**
 * The authorize URL for the active login family.
 *
 * Instagram Login has its own host and its own parameters: `force_reauth` (so a
 * merchant switching accounts is not silently reused) and `enable_fb_login=false`
 * (so the Instagram dialog does not offer a Facebook sign-in that this app's
 * scope family cannot honour).
 */
export function authorizeUrl(state: string): string {
  const mode = instagramLoginMode();

  if (mode === "unified") {
    // The generated login URL from the dashboard, reproduced: no scope, the
    // configuration carries the permissions and the assets to share.
    const params = new URLSearchParams({
      client_id: metaAppId() ?? "",
      config_id: instagramConfigId() ?? "",
      redirect_uri: metaRedirectUri(),
      response_type: "code",
      state,
      // Meta's own generated URL includes this for the Unified configuration.
      override_default_response_type: "true",
    });
    return `https://www.facebook.com/${META_GRAPH_VERSION}/dialog/oauth?${params.toString()}`;
  }

  if (mode === "instagram") {
    const params = new URLSearchParams({
      client_id: metaAppId() ?? "",
      redirect_uri: metaRedirectUri(),
      response_type: "code",
      scope: instagramScopes(mode).join(","),
      state,
      force_reauth: "true",
      enable_fb_login: "false",
    });
    return `https://www.instagram.com/oauth/authorize?${params.toString()}`;
  }

  const params = new URLSearchParams({
    client_id: metaAppId() ?? "",
    redirect_uri: metaRedirectUri(),
    state,
    response_type: "code",
    scope: instagramScopes(mode).join(","),
  });
  return `https://www.facebook.com/${META_GRAPH_VERSION}/dialog/oauth?${params.toString()}`;
}

// --- state ------------------------------------------------------------------

export async function createInstagramState(params: {
  orgId: string;
  userId: string;
  returnTo: string;
}): Promise<string> {
  const db = adminClient();
  const state = randomBytes(32).toString("hex");
  const { error } = await db.from("instagram_oauth_states").insert({
    state,
    org_id: params.orgId,
    user_id: params.userId,
    return_to: params.returnTo.startsWith("/") ? params.returnTo : "/agent",
  });
  if (error) throw new AppError("oauth_state_failed", 500, "Could not start the Instagram connection.");
  return state;
}

export async function consumeInstagramState(state: string): Promise<{
  orgId: string;
  userId: string;
  returnTo: string;
}> {
  const db = adminClient();
  const { data: row } = await db
    .from("instagram_oauth_states")
    .update({ consumed_at: new Date().toISOString() })
    .eq("state", state)
    .is("consumed_at", null)
    .gt("expires_at", new Date().toISOString())
    .select("org_id, user_id, return_to")
    .maybeSingle();

  if (!row) throw new AppError("oauth_state_invalid", 400, "This Instagram link is invalid or has expired.");
  return { orgId: row.org_id as string, userId: row.user_id as string, returnTo: row.return_to as string };
}

// --- graph ------------------------------------------------------------------

type GraphError = { error?: { message?: string; type?: string; code?: number } };

async function graphGet<T>(path: string, params: Record<string, string>): Promise<T> {
  const url = `${GRAPH}/${META_GRAPH_VERSION}/${path}?${new URLSearchParams(params).toString()}`;
  const res = await fetch(url, { cache: "no-store" });
  const json = (await res.json().catch(() => ({}))) as T & GraphError;
  if (!res.ok || json.error) {
    throw new AppError(
      "meta_api_error",
      502,
      // Meta's own message is the only useful explanation; never echo the token.
      json.error?.message ?? "Instagram did not accept that request.",
    );
  }
  return json;
}

/**
 * code -> short-lived token.
 *
 * `metaUserId` is the Instagram-scoped user id that the Instagram Login exchange
 * also returns. It is not the publishable account id — it is the token owner — but
 * it is what lets a failure say WHICH account answered, so it is passed back.
 */
export async function exchangeCode(
  code: string,
): Promise<{ token: string; metaUserId: string | null }> {
  const mode = instagramLoginMode();

  if (mode === "unified") {
    // One server-side GET on graph.facebook.com, with redirect_uri required.
    // It answers with a Business Integration System User token; `expires_in` is
    // frequently absent because the configuration says "never expires".
    const url = new URL(`https://graph.facebook.com/${META_GRAPH_VERSION}/oauth/access_token`);
    url.searchParams.set("client_id", metaAppId() ?? "");
    url.searchParams.set("client_secret", metaAppSecret() ?? "");
    url.searchParams.set("redirect_uri", metaRedirectUri());
    url.searchParams.set("code", code);

    let res: Response;
    try {
      res = await fetch(url.toString(), { cache: "no-store", signal: AbortSignal.timeout(20_000) });
    } catch {
      throw new AppError("token_exchange_failed", 502, "Could not reach Meta to finish connecting.");
    }
    const json = (await res.json().catch(() => null)) as
      | { access_token?: string; expires_in?: number; error?: { message?: string; code?: number } }
      | null;

    if (!res.ok || !json?.access_token) {
      throw new AppError(
        "token_exchange_failed",
        502,
        `Meta rejected the sign-in: ${(json?.error?.message ?? `HTTP ${res.status}`).slice(0, 200)}`,
      );
    }
    return { token: json.access_token, metaUserId: null };
  }

  if (mode === "instagram") {
    // Instagram Login exchanges on api.instagram.com as form data, not as a
    // graph.facebook.com query. Using the wrong one returns a bare 400 that looks
    // like a bad code and is actually a bad host.
    const form = new URLSearchParams({
      client_id: metaAppId() ?? "",
      client_secret: metaAppSecret() ?? "",
      grant_type: "authorization_code",
      redirect_uri: metaRedirectUri(),
      code,
    });

    let res: Response;
    try {
      res = await fetch("https://api.instagram.com/oauth/access_token", {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: form.toString(),
        cache: "no-store",
        signal: AbortSignal.timeout(20_000),
      });
    } catch {
      throw new AppError("token_exchange_failed", 502, "Could not reach Instagram to finish connecting.");
    }

    const json = (await res.json().catch(() => null)) as
      | {
          access_token?: string;
          user_id?: string | number;
          error_type?: string;
          error_message?: string;
        }
      | null;

    if (!res.ok || !json?.access_token) {
      const why = json?.error_message ?? `HTTP ${res.status}`;
      throw new AppError(
        "token_exchange_failed",
        502,
        `Instagram rejected the sign-in: ${why.slice(0, 200)}`,
      );
    }
    return { token: json.access_token, metaUserId: json.user_id ? String(json.user_id) : null };
  }

  const json = await graphGet<{ access_token?: string }>("oauth/access_token", {
    client_id: metaAppId() ?? "",
    client_secret: metaAppSecret() ?? "",
    redirect_uri: metaRedirectUri(),
    code,
  });
  if (!json.access_token) {
    throw new AppError("token_exchange_failed", 502, "Instagram did not return an access token.");
  }
  return { token: json.access_token, metaUserId: null };
}

/** short-lived -> long-lived (~60 days). Falls back to the short token on failure. */
export async function longLivedToken(shortToken: string): Promise<{ token: string; expiresAt: string | null }> {
  const mode = instagramLoginMode();

  if (mode === "unified") {
    // Nothing to exchange: the system-user token is already long-lived, and its
    // lifetime is a property of the configuration, not of this token. There is
    // no refresh endpoint for it either, so an expiry means "reconnect".
    return { token: shortToken, expiresAt: null };
  }

  if (mode === "instagram") {
    // graph.instagram.com/access_token?grant_type=ig_exchange_token
    try {
      const url = new URL("https://graph.instagram.com/access_token");
      url.searchParams.set("grant_type", "ig_exchange_token");
      url.searchParams.set("client_secret", metaAppSecret() ?? "");
      url.searchParams.set("access_token", shortToken);
      const res = await fetch(url.toString(), { cache: "no-store", signal: AbortSignal.timeout(20_000) });
      const json = (await res.json().catch(() => null)) as
        | { access_token?: string; expires_in?: number }
        | null;
      if (!res.ok || !json?.access_token) return { token: shortToken, expiresAt: null };
      return {
        token: json.access_token,
        expiresAt: json.expires_in ? new Date(Date.now() + json.expires_in * 1000).toISOString() : null,
      };
    } catch {
      return { token: shortToken, expiresAt: null };
    }
  }

  try {
    const json = await graphGet<{ access_token?: string; expires_in?: number }>("oauth/access_token", {
      grant_type: "fb_exchange_token",
      client_id: metaAppId() ?? "",
      client_secret: metaAppSecret() ?? "",
      fb_exchange_token: shortToken,
    });
    const token = json.access_token ?? shortToken;
    const expiresAt = json.expires_in ? new Date(Date.now() + json.expires_in * 1000).toISOString() : null;
    return { token, expiresAt };
  } catch {
    return { token: shortToken, expiresAt: null };
  }
}

export type ConnectedInstagramAccount = {
  igUserId: string;
  username: string | null;
  accountType: string | null;
  pageId: string | null;
  pageName: string | null;
  token: string;
  expiresAt: string | null;
  scopes: string[];
};

/**
 * Resolves the Instagram Business/Creator account behind the Facebook Pages the
 * seller granted. Instagram-login-only accounts have no `instagram_business_account`,
 * so we look for it and explain plainly when it is missing.
 */
/** The two-step exchange the callback needs, in one call. */
export async function exchangeCodeForLongLivedToken(code: string): Promise<{
  token: string;
  expiresAt: string | null;
  metaUserId: string | null;
}> {
  const short = await exchangeCode(code);
  const long = await longLivedToken(short.token);
  return { ...long, metaUserId: short.metaUserId };
}

export async function resolveInstagramAccount(token: string, scopes: string[]): Promise<ConnectedInstagramAccount> {
  if (instagramLoginMode() === "unified") {
    return resolveViaAssignedAccounts(token, scopes);
  }

  if (instagramLoginMode() === "instagram") {
    // Instagram Login: the token IS the Instagram account's. No pages, no
    // instagram_business_account lookup — /me on graph.instagram.com already
    // returns the id that publishing needs in the path.
    const me = await fetch(
      `https://graph.instagram.com/${META_GRAPH_VERSION}/me?fields=user_id,username,account_type,id&access_token=${encodeURIComponent(token)}`,
      { cache: "no-store", signal: AbortSignal.timeout(20_000) },
    );
    const json = (await me.json().catch(() => null)) as
      | { user_id?: string; id?: string; username?: string; account_type?: string; error?: { message?: string } }
      | null;

    const igId = json?.user_id ?? json?.id ?? null;
    if (!me.ok || !igId) {
      throw new AppError(
        "instagram_account_unresolved",
        409,
        `Instagram did not return an account for this login${json?.error?.message ? `: ${json.error.message.slice(0, 160)}` : "."} Make sure it is a Business or Creator account.`,
      );
    }

    return {
      igUserId: String(igId),
      username: json?.username ?? null,
      accountType: json?.account_type ?? null,
      pageId: null,
      pageName: null,
      token,
      expiresAt: null,
      scopes,
    };
  }

  return resolveViaFacebookPages(token, scopes);
}

/**
 * Unified Login: find the Instagram accounts shared from the customer's business
 * portfolio.
 *
 * `/me` is the system user here, not the Instagram account, so the id that
 * publishing needs has to be discovered. A successful code exchange does NOT
 * prove an account was shared — an empty list is a real outcome and must be
 * reported as one, never as a connected account with no id.
 */
/**
 * Reads back what the token ACTUALLY carries, for when account discovery comes
 * back empty.
 *
 * `debug_token` needs an app access token (`app_id|app_secret`) and returns the
 * scopes the grant really has, which is the only way to tell the difference
 * between "the merchant did not tick the Instagram account" and "the token is
 * missing a permission the configuration promised us". Returns a short string
 * that is safe to show in an error and to log — never the token.
 */
async function describeUnifiedGrant(token: string): Promise<string> {
  const appId = metaAppId();
  const secret = metaAppSecret();
  if (!appId || !secret) return "no app credentials to inspect the grant with";

  try {
    const url = new URL(`https://graph.facebook.com/${META_GRAPH_VERSION}/debug_token`);
    url.searchParams.set("input_token", token);
    url.searchParams.set("access_token", `${appId}|${secret}`);
    const res = await fetch(url.toString(), { cache: "no-store", signal: AbortSignal.timeout(15_000) });
    const json = (await res.json().catch(() => null)) as
      | {
          data?: {
            scopes?: string[];
            is_valid?: boolean;
            expires_at?: number;
            type?: string;
            granular_scopes?: Array<{ scope?: string; target_ids?: string[] }>;
          };
        }
      | null;

    const scopes = json?.data?.scopes ?? [];
    const igScopes = (json?.data?.granular_scopes ?? [])
      .filter((g) => (g.scope ?? "").startsWith("instagram_"))
      .map((g) => `${g.scope}(${g.target_ids?.length ?? 0} asset${(g.target_ids?.length ?? 0) === 1 ? "" : "s"})`);

    const parts = [
      `valid=${json?.data?.is_valid ? "yes" : "no"}`,
      `type=${json?.data?.type ?? "unknown"}`,
      `scopes=[${scopes.join(", ")}]`,
    ];
    if (igScopes.length) parts.push(`instagram assets: ${igScopes.join(", ")}`);

    // The decisive signal: a granted publish scope with zero assets means the
    // Instagram account was never shared, which is a merchant action, not a code
    // bug and not necessarily a missing permission.
    const publish = (json?.data?.granular_scopes ?? []).find(
      (g) => g.scope === "instagram_content_publish",
    );
    if (publish && (publish.target_ids?.length ?? 0) === 0) {
      parts.push("publish granted but NO Instagram account shared");
    }
    return parts.join("; ");
  } catch {
    return "grant inspection unavailable";
  }
}

async function resolveViaAssignedAccounts(
  token: string,
  scopes: string[],
): Promise<ConnectedInstagramAccount> {
  const base = `https://graph.facebook.com/${META_GRAPH_VERSION}`;

  type AssignedPage = {
    data?: Array<{ id?: string; username?: string }>;
    paging?: { next?: string };
    error?: { message?: string };
  };

  const accounts: Array<{ id: string; username?: string }> = [];
  let next: string | null =
    `${base}/me/assigned_instagram_accounts?fields=id,username&limit=50&access_token=${encodeURIComponent(token)}`;

  // Paginate, but only ever follow a link back to graph.facebook.com.
  for (let page = 0; page < 10 && next; page++) {
    let res: Response;
    try {
      res = await fetch(next, { cache: "no-store", signal: AbortSignal.timeout(20_000) });
    } catch {
      throw new AppError("instagram_unreachable", 502, "Could not reach Meta to read the shared accounts.");
    }
    const json = (await res.json().catch(() => null)) as AssignedPage | null;

    if (!res.ok || json?.error) {
      throw new AppError(
        "instagram_account_unresolved",
        409,
        `Meta would not list the shared Instagram accounts: ${(json?.error?.message ?? `HTTP ${res.status}`).slice(0, 180)}. Reconnect and make sure the Instagram account is shared with the app.`,
      );
    }

    for (const a of json?.data ?? []) {
      if (a?.id) accounts.push({ id: String(a.id), username: a.username });
    }

    const candidate = json?.paging?.next ?? null;
    next = candidate && candidate.startsWith("https://graph.facebook.com/") ? candidate : null;
  }

  if (!accounts.length) {
    // Report the grant, not a guess. This is the difference between
    // "you did not tick the account" and "the token is missing a permission",
    // and it is decided by the token itself rather than by my hunch.
    const grant = await describeUnifiedGrant(token);
    throw new AppError(
      "no_instagram_account",
      409,
      `Sign-in worked, but no Instagram account came back. Grant detail: ${grant}. ` +
        "If the grant shows no Instagram assets, run the connection again and tick your Instagram account on the assets step. " +
        "If it shows assets but this list is still empty, add business_management to the same Facebook Login for Business configuration and reconnect.",
    );
  }

  // One account is the common case. With several, the first shared is used and
  // the name is stored so the UI can show which one is connected.
  const chosen = accounts[0];

  let username = chosen.username ?? null;
  let accountType: string | null = null;
  try {
    const meRes = await fetch(
      `${base}/${chosen.id}?fields=username,account_type&access_token=${encodeURIComponent(token)}`,
      { cache: "no-store", signal: AbortSignal.timeout(15_000) },
    );
    const me = (await meRes.json().catch(() => null)) as
      | { username?: string; account_type?: string }
      | null;
    username = me?.username ?? username;
    accountType = me?.account_type ?? null;
  } catch {
    /* the id is what publishing needs */
  }

  return {
    igUserId: chosen.id,
    username,
    accountType,
    pageId: null,
    pageName: null,
    token,
    expiresAt: null,
    scopes,
  };
}

/** The Facebook Login route: reach the account through the linked Page. */
async function resolveViaFacebookPages(token: string, scopes: string[]): Promise<ConnectedInstagramAccount> {
  const pages = await graphGet<{
    data?: Array<{
      id: string;
      name?: string;
      access_token?: string;
      instagram_business_account?: { id: string; username?: string };
    }>;
  }>("me/accounts", {
    // A page token is what publishing needs; ask for the full page object.
    fields: "id,name,access_token,instagram_business_account{id,username}",
    access_token: token,
  });

  const withIg = (pages.data ?? []).find((p) => p.instagram_business_account?.id);
  if (!withIg?.instagram_business_account) {
    throw new AppError(
      "no_instagram_business_account",
      409,
      "No Instagram Business or Creator account is linked to your Facebook Pages. Link one in the Instagram app, then connect again.",
    );
  }

  const igId = withIg.instagram_business_account.id;
  const pageToken = withIg.access_token ?? token;

  // account_type tells us whether Instagram will accept content publishing.
  let username = withIg.instagram_business_account.username ?? null;
  let accountType: string | null = null;
  try {
    const me = await graphGet<{ username?: string; account_type?: string }>(igId, {
      fields: "username,account_type",
      access_token: pageToken,
    });
    username = me.username ?? username;
    accountType = me.account_type ?? null;
  } catch {
    /* non-fatal: the id is what publishing uses */
  }

  return {
    igUserId: igId,
    username,
    accountType,
    pageId: withIg.id,
    pageName: withIg.name ?? null,
    // The Page token is the one that can publish on the IG account's behalf.
    token: pageToken,
    expiresAt: null,
    scopes,
  };
}

/** Seals the token and upserts the account for this org. */
export async function saveInstagramAccount(params: {
  orgId: string;
  userId: string;
  account: ConnectedInstagramAccount;
  tokenExpiresAt: string | null;
}): Promise<{ id: string; igUserId: string; username: string | null }> {
  const db = adminClient();

  const { data: row, error } = await db
    .from("instagram_accounts")
    .upsert(
      {
        org_id: params.orgId,
        ig_user_id: params.account.igUserId,
        username: params.account.username,
        account_type: params.account.accountType,
        page_id: params.account.pageId,
        page_name: params.account.pageName,
        connection_status: "connected",
        scopes: params.account.scopes,
        token_expires_at: params.tokenExpiresAt ?? params.account.expiresAt,
        last_verified_at: new Date().toISOString(),
        last_error: null,
        created_by: params.userId,
      },
      { onConflict: "ig_user_id" },
    )
    .select("id, ig_user_id, username")
    .single();

  if (error || !row) {
    throw new AppError("instagram_save_failed", 500, "The Instagram account could not be saved.");
  }

  // Re-seal on every connect: a rotated token replaces the old ciphertext.
  const sealed = sealSecret(params.account.token);
  const { error: credErr } = await db.from("instagram_credentials").upsert(
    {
      instagram_account_id: row.id,
      // base64 in base64-named TEXT columns, the same shape Shopify uses.
      // Writing these into bytea columns stored the base64 string's utf8 bytes
      // instead of the 16 raw bytes, so the auth tag was 24 chars long and
      // every decrypt failed with "Invalid authentication tag length".
      ct_b64: sealed.ciphertext.toString("base64"),
      iv_b64: sealed.iv.toString("base64"),
      tag_b64: sealed.authTag.toString("base64"),
      key_version: sealed.keyVersion,
      updated_at: new Date().toISOString(),
    },
    { onConflict: "instagram_account_id" },
  );
  if (credErr) throw new AppError("instagram_token_save_failed", 500, "The Instagram token could not be stored.");

  await db.from("audit_log").insert({
    org_id: params.orgId,
    actor_type: "user",
    actor_id: params.userId,
    action: "instagram.connected",
    entity_type: "instagram_account",
    entity_id: row.id,
    // Never the token, never the scopes' payload — just what was linked.
    metadata: { ig_user_id: params.account.igUserId, username: params.account.username, page_id: params.account.pageId },
  });

  return { id: row.id as string, igUserId: row.ig_user_id as string, username: (row.username as string | null) ?? null };
}

export async function disconnectInstagram(orgId: string, userId: string): Promise<void> {
  const db = adminClient();
  const { data } = await db
    .from("instagram_accounts")
    .update({ connection_status: "revoked" })
    .eq("org_id", orgId)
    .select("id");
  await db.from("audit_log").insert({
    org_id: orgId,
    actor_type: "user",
    actor_id: userId,
    action: "instagram.disconnected",
    entity_type: "instagram_account",
    entity_id: data?.[0]?.id ?? null,
    metadata: {},
  });
}

/** Whether this workspace has a live Instagram connection. */
export async function instagramStatus(orgId: string): Promise<{
  connected: boolean;
  username: string | null;
}> {
  const db = adminClient();
  const { data } = await db
    .from("instagram_accounts")
    .select("username, connection_status")
    .eq("org_id", orgId)
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  return {
    connected: data?.connection_status === "connected",
    username: (data?.username as string | null) ?? null,
  };
}
