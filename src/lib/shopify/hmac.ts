import { createHmac, timingSafeEqual } from "node:crypto";

/**
 * Pure Shopify OAuth HMAC logic — no DB, no secrets, no `server-only` marker, so
 * it can be unit-tested directly.
 *
 * Must match Shopify's reference implementation exactly:
 *  - exclude `hmac` and `signature`
 *  - sort remaining keys lexicographically
 *  - join repeated keys with ","
 *  - build "k=v&k=v" from the RAW (URL-decoded) values — NO extra percent/&/=
 *    escaping. Escaping here breaks real installs: `host` is base64 and routinely
 *    contains '=' padding.
 */

export function buildHmacMessage(params: URLSearchParams): string {
  const keys = [...new Set([...params.keys()])]
    .filter((k) => k !== "hmac" && k !== "signature")
    .sort();

  return keys.map((key) => `${key}=${params.getAll(key).join(",")}`).join("&");
}

export function computeHmac(message: string, secret: string): string {
  return createHmac("sha256", secret).update(message, "utf8").digest("hex");
}

export function verifyOAuthHmac(params: URLSearchParams, secret: string): boolean {
  const provided = params.get("hmac");
  if (!provided) return false;

  const a = Buffer.from(computeHmac(buildHmacMessage(params), secret), "utf8");
  const b = Buffer.from(provided.toLowerCase(), "utf8");
  return a.length === b.length && timingSafeEqual(a, b);
}

// A Shopify store handle: 1-60 chars, alphanumeric + hyphens, not ending in a
// hyphen. Accepting the bare handle is a UX affordance only — every caller
// appends `.myshopify.com` before using it as a host.
const SHOP_HANDLE_RE = /^[a-z0-9][a-z0-9-]{0,58}[a-z0-9]$|^[a-z0-9]$/;
const SHOP_RE = /^[a-z0-9][a-z0-9-]*\.myshopify\.com$/;

/** Canonical shop-domain normalisation used at every entry point. */
export function normalizeShopDomain(input: string): string | null {
  const cleaned = input
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, "")
    .replace(/\/.*$/, "")
    .replace(/\.$/, "");
  if (SHOP_RE.test(cleaned)) return cleaned;
  if (SHOP_HANDLE_RE.test(cleaned)) return `${cleaned}.myshopify.com`;
  return null;
}
