import "server-only";

import {
  createCipheriv,
  createDecipheriv,
  createHash,
  randomBytes,
  timingSafeEqual,
} from "node:crypto";

/**
 * AES-256-GCM envelope for Shopify access tokens.
 *
 * - Key comes from SHOPIFY_TOKEN_ENC_KEY (base64, 32 bytes), server-only.
 * - IV is random per token; the auth tag is stored alongside.
 * - key_version allows rotation without a re-encrypt migration of every row.
 *
 * Tokens are ONLY decrypted inside the Shopify client, immediately before an
 * Admin API call. They never enter logs, prompts, API responses, or the DAL.
 */

const ALGO = "aes-256-gcm";
const KEY_VERSION = 1;

function loadKey(): Buffer {
  const raw = process.env.SHOPIFY_TOKEN_ENC_KEY;
  if (!raw) throw new Error("SHOPIFY_TOKEN_ENC_KEY is not set");
  const key = Buffer.from(raw, "base64");
  if (key.length !== 32) {
    throw new Error("SHOPIFY_TOKEN_ENC_KEY must decode to exactly 32 bytes");
  }
  return key;
}

export type SealedSecret = {
  ciphertext: Buffer;
  iv: Buffer;
  authTag: Buffer;
  keyVersion: number;
};

export function sealSecret(plaintext: string): SealedSecret {
  const iv = randomBytes(12);
  const cipher = createCipheriv(ALGO, loadKey(), iv);
  const ciphertext = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  return {
    ciphertext,
    iv,
    authTag: cipher.getAuthTag(),
    keyVersion: KEY_VERSION,
  };
}

export function openSecret(sealed: {
  ciphertext: Buffer | Uint8Array | string;
  iv: Buffer | Uint8Array | string;
  authTag: Buffer | Uint8Array | string;
  keyVersion: number;
}): string {
  if (sealed.keyVersion !== KEY_VERSION) {
    throw new Error(`Unsupported secret key_version ${sealed.keyVersion}`);
  }
  const toBuf = (v: Buffer | Uint8Array | string) =>
    typeof v === "string" ? Buffer.from(v, "base64") : Buffer.from(v);

  const decipher = createDecipheriv(ALGO, loadKey(), toBuf(sealed.iv));
  decipher.setAuthTag(toBuf(sealed.authTag));
  return Buffer.concat([decipher.update(toBuf(sealed.ciphertext)), decipher.final()]).toString("utf8");
}

/** Stable hash used for idempotency keys and request fingerprints. */
export function sha256(input: string | Buffer): string {
  return createHash("sha256").update(input).digest("hex");
}

/** Canonical JSON so equal semantics always hash equally. */
export function stableHash(value: unknown): string {
  return sha256(canonicalize(value));
}

export function canonicalize(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value) ?? "null";
  if (Array.isArray(value)) return `[${value.map(canonicalize).join(",")}]`;
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([k, v]) => `${JSON.stringify(k)}:${canonicalize(v)}`);
  return `{${entries.join(",")}}`;
}

export function constantTimeEqual(a: string, b: string): boolean {
  const ba = Buffer.from(a);
  const bb = Buffer.from(b);
  if (ba.length !== bb.length) return false;
  return timingSafeEqual(ba, bb);
}

/** Hash an IP for audit rows without storing the raw address. */
export function hashIp(ip: string | null | undefined, salt = "karobar-audit"): string | null {
  if (!ip) return null;
  return sha256(`${salt}:${ip}`).slice(0, 32);
}
