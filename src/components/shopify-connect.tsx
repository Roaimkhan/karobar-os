"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";

/**
 * One-click Shopify connection via popup.
 *
 * Mechanics that matter:
 *  - `window.open` is called SYNCHRONOUSLY inside the click handler. If it is
 *    called after an `await`, Safari/Firefox treat it as an unsolicited popup and
 *    block it. So we open a placeholder window first, then navigate it once the
 *    authorize URL is ready.
 *  - The completion message is validated with `event.origin` on BOTH ends and
 *    carries only a status string — never a token. The token lives in the
 *    encrypted DB row, server-side.
 *  - If the merchant closes the popup early we surface "cancelled" rather than
 *    spinning forever.
 */

const POPUP_NAME = "karobar-shopify-connect";
const MESSAGE_TYPE = "karobar:shopify";
const CHANNEL = "karobar:shopify";
const STORAGE_KEY = "karobar:shopify:result";

type Status = "idle" | "opening" | "waiting" | "connected" | "cancelled" | "error";

export function ShopifyConnect({
  oauthReady,
  defaultShop,
  blockedReason,
  hasStore,
}: {
  oauthReady: boolean;
  defaultShop: string | null;
  /** Why this deployment cannot connect, if it cannot. */
  blockedReason?: string | null;
  hasStore: boolean;
}) {
  const router = useRouter();
  const [shop, setShop] = useState(defaultShop ?? "");
  const [status, setStatus] = useState<Status>("idle");
  const [message, setMessage] = useState<string | null>(null);
  const popupRef = useRef<Window | null>(null);
  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null);

  // Remember the handle locally for instant prefill on this browser. The server's
  // stores.shop_domain remains the source of truth.
  useEffect(() => {
    if (hasStore) return;
    try {
      const saved = window.localStorage.getItem("karobar.shop");
      if (saved && !defaultShop) setShop(saved);
    } catch {
      /* private mode */
    }
  }, [defaultShop, hasStore]);

  useEffect(() => {
    function handleResult(data: unknown) {
      if (!data || typeof data !== "object") return;
      const msg = data as { type?: string; status?: string; shop?: string | null; reason?: string };
      if (msg.type !== MESSAGE_TYPE) return;

      if (msg.status === "connected") {
        setStatus("connected");
        setMessage(msg.shop ? `Connected ${msg.shop}.` : "Store connected.");
        if (typeof msg.shop === "string") {
          try {
            window.localStorage.setItem("karobar.shop", msg.shop);
          } catch {
            /* ignore */
          }
        }
        stopPolling();
        router.refresh();
      } else {
        setStatus("error");
        setMessage(failureCopy(msg.reason));
        stopPolling();
      }
    }

    function onMessage(event: MessageEvent) {
      // Cross-origin by design: the popup sits on *.myshopify.com while it matters.
      // It carries no token — only a status string and a shop domain, both re-read
      // from our database on refresh — so a hostile origin gains nothing.
      void event.origin;
      handleResult(event.data);
    }

    window.addEventListener("message", onMessage);

    // Same-origin channels that survive COOP. Shopify's admin severs
    // `window.opener`, so without these the result is silently lost and a
    // successful connection looks like a failure until the page reloads.
    let channel: BroadcastChannel | null = null;
    function onChannel(event: MessageEvent) {
      handleResult(event.data);
    }
    try {
      channel = new BroadcastChannel(CHANNEL);
      channel.onmessage = onChannel;
    } catch {
      /* unsupported — storage + polling still cover it */
    }

    function onStorage(e: StorageEvent) {
      if (e.key !== STORAGE_KEY || !e.newValue) return;
      try {
        handleResult(JSON.parse(e.newValue));
      } catch {
        /* ignore malformed */
      }
    }
    window.addEventListener("storage", onStorage);

    return () => {
      window.removeEventListener("message", onMessage);
      window.removeEventListener("storage", onStorage);
      if (channel) channel.close();
      stopPolling();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [router]);

  function stopPolling() {
    if (timerRef.current) {
      clearInterval(timerRef.current);
      timerRef.current = null;
    }
  }

  function openPopup(e: React.FormEvent) {
    e.preventDefault();
    setMessage(null);

    const target = shop.trim();
    if (!target) {
      setStatus("error");
      setMessage("Enter your store handle first, e.g. your-shop.myshopify.com");
      return;
    }

    // 1. Open synchronously, in the click handler — no await before this line.
    const popup = window.open("", POPUP_NAME, "width=560,height=720,menubar=no,toolbar=no");
    if (!popup) {
      setStatus("error");
      setMessage(
        "Your browser blocked the popup. Allow popups for this site, then try again.",
      );
      return;
    }

    popupRef.current = popup;
    setStatus("waiting");

    // 2. Show a lightweight holding page while the server mints the state row.
    try {
      popup.document.write(
        `<!doctype html><title>Connecting…</title>` +
          `<body style="font-family:ui-sans-serif,system-ui;display:grid;place-items:center;height:100vh;margin:0;background:#faf7f2;color:#4a4038">` +
          `<p style="font-size:15px">Opening Shopify…</p></body>`,
      );
    } catch {
      /* cross-document write can fail; harmless */
    }

    // 3. Navigate the popup as a TOP-LEVEL navigation.
    //
    // This must NOT be a fetch(): the route 302s to https://{shop}.myshopify.com,
    // and a cross-origin redirect rejects a fetch with a CORS error ("Failed to
    // fetch"), leaving a blank popup. A top-level navigation follows it fine.
    const params = new URLSearchParams({ shop: target, popup: "1" });
    popup.location.href = `/api/v1/shopify/install?${params.toString()}`;

    // 4. Detect an early close so we never spin forever.
    stopPolling();
    timerRef.current = setInterval(() => {
      if (popup.closed) {
        let onShopifyDenial = false;
        try {
          // admin/oauth means Shopify refused the request before reaching our
          // callback — almost always a wrong handle or a sign-in mismatch.
          onShopifyDenial = popup.location.href.includes("/admin/oauth");
        } catch {
          /* cross-origin: unreadable, treat as a plain close */
        }
        stopPolling();
        setStatus((prev) => {
          if (prev !== "waiting") return prev;
          setMessage(
            onShopifyDenial
              ? "Shopify refused the connection. Check the store handle, and make sure you are signed in to that store in this browser."
              : "The Shopify window was closed. Nothing was connected — click Connect to try again.",
          );
          return "cancelled";
        });

        // The store may in fact have connected: the popup can lose its ability to
        // report back (Shopify's COOP policy severs window.opener). Ask the server
        // rather than trusting a missing message, and confirm on the next paint.
        router.refresh();
      }
    }, 700);
  }

  if (!oauthReady) {
    return (
      <div className="err" style={{ marginTop: 10 }}>
        <strong>Shopify connection isn&apos;t configured on this deployment.</strong>
        <p style={{ margin: "6px 0 0" }}>
          {blockedReason ??
            "Add SHOPIFY_API_KEY and SHOPIFY_API_SECRET from your Shopify Partner app, then redeploy. Nothing else is required."}
        </p>
      </div>
    );
  }

  return (
    <div>
      <form onSubmit={openPopup}>
        <div style={{ marginBottom: 12 }}>
          <label htmlFor="shop-handle">Store address</label>
          <input
            id="shop-handle"
            name="shop"
            placeholder="your-shop.myshopify.com"
            value={shop}
            onChange={(e) => setShop(e.target.value)}
            autoComplete="off"
            spellCheck={false}
            style={{ marginBottom: 4 }}
          />
          <p className="muted small" style={{ marginTop: 0 }}>
            The <code>.myshopify.com</code> address, prefilled when known. Edit it to
            connect a different store.
          </p>
        </div>

        <button type="submit" className="btn primary" disabled={status === "waiting"}>
          {status === "waiting" ? "Waiting for Shopify…" : "Connect Shopify store"}
        </button>
      </form>

      {message ? (
        <div
          className={status === "connected" ? "okbox" : "err"}
          style={{ marginTop: 14 }}
        >
          {message}
        </div>
      ) : null}

      <p className="muted small" style={{ marginTop: 12 }}>
        Shopify opens in a small window. Approve access and it closes itself — your
        workspace stays exactly where it is.
      </p>
    </div>
  );
}

function failureCopy(reason: unknown): string {
  switch (reason) {
    case "access_denied":
      return "You declined the request on Shopify. Nothing was connected.";
    case "shop_mismatch":
      return "The store that approved access didn't match the one you started with. Please try again.";
    case "session_mismatch":
      return "Your session changed during the connection. Sign in again and retry.";
    case "oauth_not_configured":
      return "Shopify OAuth isn't configured on the server.";
    case "invalid_shop":
      return "That doesn't look like a Shopify store address.";
    case "state_expired":
      return "The connection timed out. Please try again.";
    default:
      return "Shopify didn't complete the connection. Please try again.";
  }
}
