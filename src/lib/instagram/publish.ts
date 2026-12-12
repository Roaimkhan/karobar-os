import "server-only";

import { adminClient } from "@/lib/supabase/admin";
import { AppError } from "@/lib/errors";
import { openSecret } from "@/lib/crypto";
import { META_GRAPH_VERSION, instagramLoginMode } from "@/lib/instagram/oauth";

/**
 * Instagram publishing (Instagram Graph API, two-step container flow).
 *
 * Publishing a photo is deliberately asynchronous on Meta's side:
 *   1. POST /{ig-user-id}/media            -> creation_id (a container)
 *   2. poll GET /{creation_id}?fields=status_code until FINISHED
 *   3. POST /{ig-user-id}/media_publish    -> media id (now public)
 *
 * The container step is the one that fails for reasons the merchant can fix, and
 * Meta reports those reasons later (in the poll), not in the POST response — so a
 * successful POST is never treated as "posted". Only step 3 is.
 *
 * `image_url` must be a public HTTPS URL Meta can fetch. Our bucket is private,
 * so the caller signs a URL with a long enough window for Meta to ingest it.
 */

/**
 * The host depends on the login family, and the two are not interchangeable:
 * Instagram Login tokens work only on graph.instagram.com, Facebook Login tokens
 * only on graph.facebook.com. Sending a token to the wrong host returns a 190
 * "invalid token" that sends you looking for a credential problem that is not
 * there.
 */
function graphBase(): string {
  // Unified Login and Facebook Login both live on graph.facebook.com; only
  // Instagram Login uses graph.instagram.com. Publishing endpoints are identical
  // in all three, only the host changes.
  return instagramLoginMode() === "instagram"
    ? `https://graph.instagram.com/${META_GRAPH_VERSION}`
    : `https://graph.facebook.com/${META_GRAPH_VERSION}`;
}

export type InstagramAccount = {
  id: string;
  igUserId: string;
  username: string | null;
  token: string;
};

/** Graph errors carry a numeric code and a human explanation; keep both. */
export class InstagramGraphError extends Error {
  readonly code: string;
  readonly userMessage: string;
  readonly graphCode: number | null;
  readonly retryable: boolean;

  constructor(
    code: string,
    userMessage: string,
    graphCode: number | null = null,
    retryable = false,
  ) {
    super(`instagram:${code}`);
    this.name = "InstagramGraphError";
    this.code = code;
    this.userMessage = userMessage;
    this.graphCode = graphCode;
    this.retryable = retryable;
  }
}

/**
 * Loads the connected account for an org and unseals its token.
 *
 * The token never leaves the server and is never returned to a caller that could
 * log it.
 */
export async function loadInstagramAccount(orgId: string): Promise<InstagramAccount> {
  const db = adminClient();
  const { data: row } = await db
    .from("instagram_accounts")
    .select("id, ig_user_id, username, connection_status")
    .eq("org_id", orgId)
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();

  if (!row) {
    throw new AppError(
      "instagram_not_connected",
      409,
      "Connect an Instagram account first — the agent needs somewhere to post.",
    );
  }
  if (row.connection_status !== "connected") {
    throw new AppError(
      "instagram_needs_reconnect",
      409,
      "The Instagram connection expired. Reconnect the account to post.",
    );
  }

  const { data: cred } = await db
    .from("instagram_credentials")
    .select("ct_b64, iv_b64, tag_b64, key_version")
    .eq("instagram_account_id", row.id)
    .maybeSingle();

  if (!cred) {
    throw new AppError(
      "instagram_needs_reconnect",
      409,
      "The Instagram token is missing. Reconnect the account to post.",
    );
  }

  // Guard the shape explicitly: a wrong-length tag used to surface as the
  // opaque "Invalid authentication tag length" deep inside node:crypto.
  const tagBytes = Buffer.from((cred.tag_b64 as string | null) ?? "", "base64");
  if (tagBytes.length !== 16) {
    throw new AppError(
      "instagram_needs_reconnect",
      409,
      "The saved Instagram login is unreadable, so it has to be stored again. Reconnect the account — it takes one click.",
    );
  }

  const token = openSecret({
    ciphertext: Buffer.from(cred.ct_b64 as string, "base64"),
    iv: Buffer.from(cred.iv_b64 as string, "base64"),
    authTag: tagBytes,
    keyVersion: (cred.key_version as number | null) ?? 1,
  });

  return {
    id: row.id as string,
    igUserId: row.ig_user_id as string,
    username: (row.username as string | null) ?? null,
    token,
  };
}

/** One Graph call, with Meta's own error text preserved. */
async function graph<T>(
  path: string,
  init: { method: "GET" | "POST"; params?: Record<string, string> },
  token: string,
): Promise<T> {
  const url = new URL(`${graphBase()}${path}`);
  const body = new URLSearchParams();
  for (const [k, v] of Object.entries(init.params ?? {})) body.set(k, v);

  let res: Response;
  try {
    // The token goes in a header, never in the URL: query strings land in Meta's
    // access logs and in any proxy in between.
    const headers: Record<string, string> = { Authorization: `Bearer ${token}` };
    if (init.method === "POST") headers["Content-Type"] = "application/x-www-form-urlencoded";

    res = await fetch(
      init.method === "GET" ? `${url}?${body.toString()}` : url.toString(),
      {
        method: init.method,
        headers,
        body: init.method === "POST" ? body.toString() : undefined,
        cache: "no-store",
        signal: AbortSignal.timeout(30_000),
      },
    );
  } catch {
    throw new InstagramGraphError("network_error", "Could not reach Instagram. Try again in a moment.", null, true);
  }

  const json = (await res.json().catch(() => null)) as
    | { error?: { message?: string; code?: number; error_subcode?: number } }
    | null;

  if (!res.ok || json?.error) {
    const gcode = json?.error?.code ?? null;
    const subcode = json?.error?.error_subcode ?? null;
    const message = json?.error?.message ?? `Instagram returned HTTP ${res.status}.`;

    // 190 = invalid/expired token; 10/200 = permissions; 9007 = not allowed.
    if (gcode === 190 || gcode === 102) {
      throw new InstagramGraphError(
        "token_invalid",
        "Instagram rejected the saved login. Reconnect the account to keep posting.",
        190,
      );
    }
    if (gcode === 10 || gcode === 200 || gcode === 3) {
      throw new InstagramGraphError(
        "permission_denied",
        "Instagram did not grant permission to post for this account. Reconnect and accept the publishing permission.",
        gcode,
      );
    }
    if (gcode === 4 || gcode === 17 || gcode === 32 || gcode === 613) {
      throw new InstagramGraphError(
        "rate_limited",
        "Instagram is rate limiting posts right now. Try again in a few minutes.",
        gcode,
        true,
      );
    }
    throw new InstagramGraphError(
      "graph_error",
      `Instagram refused the request: ${message.slice(0, 200)}${subcode ? ` (subcode ${subcode})` : ""}`,
      gcode,
    );
  }

  return json as T;
}

/**
 * A permanent, public URL for Meta to fetch.
 *
 * Meta downloads the image itself, so a presigned S3 URL works only if it lives
 * long enough (Meta has been seen to fetch a minute or two late) and is public.
 * The caller passes the path; this signs it for a day.
 */
export async function publishableImageUrl(path: string): Promise<string> {
  const { signedGetUrl } = await import("@/lib/storage/s3");
  return signedGetUrl(path, 60 * 60 * 24);
}

export type ContainerState = "EXPIRED" | "ERROR" | "FINISHED" | "IN_PROGRESS" | "PUBLISHED";

/**
 * Step 1. Creates the media container from a public image URL.
 *
 * `is_carousel_item` is only set by the carousel path.
 */
export async function createImageContainer(params: {
  account: InstagramAccount;
  imageUrl: string;
  caption: string;
  isCarouselItem?: boolean;
}): Promise<string> {
  const out = await graph<{ id?: string }>(
    `/${params.account.igUserId}/media`,
    {
      method: "POST",
      params: {
        image_url: params.imageUrl,
        caption: params.caption,
        ...(params.isCarouselItem ? { is_carousel_item: "true" } : {}),
      },
    },
    params.account.token,
  );
  if (!out.id) {
    throw new InstagramGraphError("no_container", "Instagram did not accept the image.");
  }
  return out.id;
}

/** Step 2. Polls the container until Meta finishes ingesting, or gives up. */
export async function waitForContainer(params: {
  account: InstagramAccount;
  containerId: string;
  timeoutMs?: number;
}): Promise<ContainerState> {
  const deadline = Date.now() + (params.timeoutMs ?? 90_000);
  for (;;) {
    const out = await graph<{ status_code?: ContainerState; status?: string }>(
      `/${params.containerId}`,
      { method: "GET", params: { fields: "status_code,status" } },
      params.account.token,
    );
    const state = out.status_code ?? "IN_PROGRESS";
    if (state === "FINISHED" || state === "ERROR" || state === "EXPIRED" || state === "PUBLISHED") {
      return state;
    }
    if (Date.now() > deadline) return "IN_PROGRESS";
    await new Promise((r) => setTimeout(r, 2500));
  }
}

/** Step 3. The only call that makes the post public. */
export async function publishContainer(params: {
  account: InstagramAccount;
  containerId: string;
}): Promise<string> {
  const out = await graph<{ id?: string }>(
    `/${params.account.igUserId}/media_publish`,
    { method: "POST", params: { creation_id: params.containerId } },
    params.account.token,
  );
  if (!out.id) {
    throw new InstagramGraphError("publish_failed", "Instagram accepted the image but did not publish it.");
  }
  return out.id;
}

export type InstagramPublishResult = {
  mediaId: string | null;
  permalink: string | null;
  imagesPublished: number;
  note: string;
};

/**
 * Posts one image, or a carousel when several are given.
 *
 * The merchant's own upload is never the deliverable; the studio shots are. But a
 * run whose images failed still has something worth posting, so the caller may
 * pass a single fallback path — this function does not care where it came from.
 */
export async function publishImagePost(params: {
  account: InstagramAccount;
  imagePaths: string[];
  caption: string;
  /** Set by the caller's thumb-press; publishing is never implicit. */
  confirmed: boolean;
}): Promise<InstagramPublishResult> {
  if (!params.confirmed) {
    throw new AppError("confirmation_required", 422, "Confirm the post before publishing.");
  }
  const paths = params.imagePaths.filter(Boolean).slice(0, 10);
  if (!paths.length) {
    throw new AppError("no_image", 422, "There is no image to post.");
  }

  const urls = await Promise.all(paths.map((p) => publishableImageUrl(p)));

  if (urls.length === 1) {
    const containerId = await createImageContainer({
      account: params.account,
      imageUrl: urls[0],
      caption: params.caption,
    });
    const state = await waitForContainer({ account: params.account, containerId });
    if (state !== "FINISHED") {
      throw new InstagramGraphError(
        state === "ERROR" ? "container_error" : "container_timeout",
        "Instagram could not process that image. Try a different photo, or post again in a minute.",
      );
    }
    const mediaId = await publishContainer({ account: params.account, containerId });
    return {
      mediaId,
      permalink: await permalinkFor(params.account, mediaId),
      imagesPublished: 1,
      note: "Posted to Instagram.",
    };
  }

  // --- Carousel: one container per image, then a parent container -----------
  const childIds: string[] = [];
  for (const url of urls) {
    const id = await createImageContainer({
      account: params.account,
      imageUrl: url,
      caption: "",
      isCarouselItem: true,
    });
    const state = await waitForContainer({ account: params.account, containerId: id, timeoutMs: 60_000 });
    if (state !== "FINISHED") {
      throw new InstagramGraphError(
        "container_error",
        "Instagram could not process one of the images. Try again, or post fewer images.",
      );
    }
    childIds.push(id);
  }

  const parent = await graph<{ id?: string }>(
    `/${params.account.igUserId}/media`,
    {
      method: "POST",
      params: {
        media_type: "CAROUSEL",
        children: childIds.join(","),
        caption: params.caption,
      },
    },
    params.account.token,
  );
  if (!parent.id) {
    throw new InstagramGraphError("no_container", "Instagram did not accept the carousel.");
  }

  const state = await waitForContainer({ account: params.account, containerId: parent.id, timeoutMs: 90_000 });
  if (state !== "FINISHED") {
    throw new InstagramGraphError(
      "container_error",
      "Instagram could not assemble the carousel. Try posting a single image.",
    );
  }

  const mediaId = await publishContainer({ account: params.account, containerId: parent.id });
  return {
    mediaId,
    permalink: await permalinkFor(params.account, mediaId),
    imagesPublished: urls.length,
    note: `Posted ${urls.length} images to Instagram as a carousel.`,
  };
}

/**
 * The post's public link.
 *
 * Best-effort by design: the post is already live at this point, so a failed
 * lookup must not turn a success into an error and tempt a retry that would
 * double-post.
 */
async function permalinkFor(account: InstagramAccount, mediaId: string): Promise<string | null> {
  try {
    const out = await graph<{ permalink?: string }>(
      `/${mediaId}`,
      { method: "GET", params: { fields: "permalink" } },
      account.token,
    );
    return out.permalink ?? null;
  } catch {
    return null;
  }
}
