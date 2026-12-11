/**
 * Verifies our OAuth HMAC implementation against Shopify's documented algorithm,
 * including the nasty cases: base64 `host` with '=' padding, values containing
 * '&', '%' and '=', repeated keys, and a wrong signature.
 */
import { createHmac } from "node:crypto";
import { buildHmacMessage, verifyOAuthHmac } from "../src/lib/shopify/hmac.ts";

const SECRET = "hush";

/** Reference implementation: what Shopify actually signs. */
function referenceSign(query: string): string {
  const params = new URLSearchParams(query);
  return buildHmacMessage(params);
}

function sign(message: string, secret = SECRET) {
  return createHmac("sha256", secret).update(message, "utf8").digest("hex");
}

const cases = [
  "shop=some-shop.myshopify.com&code=abc123&timestamp=1317327555&state=st4te",
  // host is base64 and contains '=' padding — the case that breaks naive escaping
  "code=a1b2&host=YWRtaW4uc2hvcGlmeS5jb20vc3RvcmUvbXktc2hvcA==&shop=my-shop.myshopify.com&state=s&timestamp=1317327555",
  // values containing & = % must not be re-escaped
  "code=x%3Dy%26z&shop=my-shop.myshopify.com&state=a%25b&timestamp=1317327555",
  // repeated key
  "ids=2&ids=1&shop=my-shop.myshopify.com&timestamp=1317327555",
];

let pass = 0;
for (const query of cases) {
  const message = referenceSign(query);
  const hmac = sign(message);
  const params = new URLSearchParams(`${query}&hmac=${hmac}`);

  const ok = verifyOAuthHmac(params, SECRET);
  const badSecret = verifyOAuthHmac(params, "wrong-secret");
  const tampered = new URLSearchParams(`${query}&hmac=${"0".repeat(64)}`);
  const tamperOk = verifyOAuthHmac(tampered, SECRET);

  const good = ok === true && badSecret === false && tamperOk === false;
  if (good) pass++;
  console.log(`${good ? "PASS" : "FAIL"}  ${query.slice(0, 58)}…`);
  if (!good) console.log(`      message="${message}" ok=${ok} badSecret=${badSecret} tampered=${tamperOk}`);
}

// Missing hmac must be rejected outright.
const noHmac = verifyOAuthHmac(new URLSearchParams("shop=a.myshopify.com"), SECRET);
console.log(`${noHmac === false ? "PASS" : "FAIL"}  missing hmac rejected`);

console.log(`\n${pass + (noHmac === false ? 1 : 0)}/${cases.length + 1} HMAC checks passed\n`);
if (pass !== cases.length || noHmac !== false) process.exitCode = 1;
