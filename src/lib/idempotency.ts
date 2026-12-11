import "server-only";

import { adminClient } from "@/lib/supabase/admin";
import { sha256 } from "@/lib/crypto";
import { AppError } from "@/lib/errors";

/**
 * Request-level idempotency for mutating API calls.
 *
 * Protocol (the Stripe-style contract our mobile client will also use):
 *   1. Client sends `Idempotency-Key: <uuid>` on every mutation.
 *   2. First call claims the key, executes, stores the response.
 *   3. A retry with the same key + same body replays the stored response.
 *   4. Same key + *different* body -> 422 (client bug, not a retry).
 *   5. A key still in flight -> 409 so clients back off instead of double-writing.
 *
 * The lock has a short TTL so a crashed request cannot wedge a key forever.
 */

const LOCK_SECONDS = 60;

export type IdempotencyOutcome =
  | { replayed: false; result: unknown }
  | { replayed: true; status: number; body: unknown };

export async function withIdempotency(params: {
  key: string | null;
  orgId: string;
  userId: string;
  endpoint: string;
  payload: unknown;
  execute: () => Promise<{ status: number; body: unknown; value?: unknown }>;
}): Promise<IdempotencyOutcome> {
  const { key, orgId, userId, endpoint, payload, execute } = params;

  // No key supplied: still execute, but the endpoint must be internally safe.
  // All state-changing endpoints in this app require a key.
  if (!key) throw new AppError("idempotency_key_required", 400, "Idempotency-Key header is required");

  if (key.length < 16 || key.length > 128) {
    throw new AppError("idempotency_key_invalid", 400, "Idempotency-Key must be 16-128 characters");
  }

  const db = adminClient();
  const requestHash = sha256(`${endpoint}:${JSON.stringify(payload ?? null)}`);
  const now = new Date();
  const lockedUntil = new Date(now.getTime() + LOCK_SECONDS * 1000).toISOString();

  // --- Claim or inspect -----------------------------------------------------
  const { data: existing, error: readErr } = await db
    .from("idempotency_keys")
    .select("org_id, request_hash, response_status, response_body, locked_until")
    .eq("key", key)
    .maybeSingle();

  if (readErr) throw new AppError("idempotency_read_failed", 500, "Could not verify request idempotency");

  if (existing) {
    if (existing.org_id !== orgId) {
      // Never leak whether another tenant's key exists.
      throw new AppError("idempotency_key_conflict", 409, "This Idempotency-Key is not usable here");
    }
    if (existing.request_hash !== requestHash) {
      throw new AppError(
        "idempotency_key_reused",
        422,
        "This Idempotency-Key was already used with a different request body",
      );
    }
    if (existing.response_status !== null) {
      return { replayed: true, status: existing.response_status, body: existing.response_body };
    }
    const stillLocked = existing.locked_until && new Date(existing.locked_until) > now;
    if (stillLocked) {
      throw new AppError("request_in_flight", 409, "An identical request is still processing");
    }
  }

  const { error: claimErr } = await db.from("idempotency_keys").upsert(
    {
      key,
      org_id: orgId,
      user_id: userId,
      endpoint,
      request_hash: requestHash,
      locked_until: lockedUntil,
      expires_at: new Date(now.getTime() + 24 * 3600 * 1000).toISOString(),
    },
    { onConflict: "key" },
  );

  if (claimErr) throw new AppError("idempotency_claim_failed", 500, "Could not reserve request idempotency");

  // --- Execute --------------------------------------------------------------
  try {
    const outcome = await execute();

    await db
      .from("idempotency_keys")
      .update({
        response_status: outcome.status,
        response_body: outcome.body as never,
        locked_until: null,
      })
      .eq("key", key);

    return { replayed: false, result: outcome.value };
  } catch (err) {
    // Release the lock so a genuine retry can proceed; do NOT store the error as
    // a permanent response, since the caller may fix input and retry.
    await db.from("idempotency_keys").update({ locked_until: null }).eq("key", key);
    throw err;
  }
}

export function requireIdempotencyKey(req: Request): string | null {
  return req.headers.get("idempotency-key");
}
