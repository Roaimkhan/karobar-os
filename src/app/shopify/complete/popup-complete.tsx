"use client";

import { useEffect, useState } from "react";

/**
 * Terminal page for the connect popup.
 *
 * The store is already persisted server-side by the time this renders; this page
 * only *reports* the outcome and closes the window.
 *
 * Why three channels and not just postMessage: Shopify's admin sends a
 * Cross-Origin-Opener-Policy header, and once the popup has visited it,
 * `window.opener` is permanently null — even after navigating back to our own
 * origin. Relying on `opener` alone silently drops the result: the store connects
 * but the dashboard sits on "waiting" and then reports a failure. So:
 *
 *   1. BroadcastChannel — same-origin, unaffected by COOP.
 *   2. localStorage `storage` event — same-origin, unaffected by COOP, fires in
 *      the opener's window even when opener refs are severed.
 *   3. postMessage — used only if an opener still exists (older browsers).
 *
 * SECURITY: only a status string and the shop domain travel here. No token, no
 * session, no credential ever crosses a window boundary.
 */
const MESSAGE_TYPE = "karobar:shopify";
const CHANNEL = "karobar:shopify";
const STORAGE_KEY = "karobar:shopify:result";

type Payload = {
  type: string;
  status: "connected" | "error";
  shop: string | null;
  reason: string | null;
};

export function PopupComplete({
  status,
  shop,
  reason,
}: {
  status: "connected" | "error";
  shop?: string | null;
  reason?: string;
}) {
  const [closed, setClosed] = useState(false);

  useEffect(() => {
    const payload: Payload = {
      type: MESSAGE_TYPE,
      status,
      shop: shop ?? null,
      reason: reason ?? null,
    };

    // 1. BroadcastChannel: the co-operating listener is the dashboard.
    try {
      const bc = new BroadcastChannel(CHANNEL);
      bc.postMessage(payload);
      bc.close();
    } catch {
      /* unsupported — the other channels cover it */
    }

    // 2. localStorage: the `storage` event is delivered to the opener's window
    //    without any opener reference. A timestamp makes repeat results distinct.
    try {
      window.localStorage.setItem(
        STORAGE_KEY,
        JSON.stringify({ ...payload, at: Date.now() }),
      );
    } catch {
      /* private mode / quota */
    }

    // 3. postMessage, only when an opener survived.
    try {
      if (window.opener && window.opener !== window) {
        window.opener.postMessage(payload, window.location.origin);
      }
    } catch {
      /* ignore */
    }

    // window.close() only works for script-opened windows. If it does not take
    // effect we are a direct visit, so fall back to a normal redirect rather
    // than leaving the person staring at a dead-end.
    const closeTimer = setTimeout(() => {
      window.close();
      setTimeout(() => {
        if (!window.closed) setClosed(true);
      }, 250);
    }, 350);

    return () => clearTimeout(closeTimer);
  }, [status, shop, reason]);

  return (
    <main
      className="app-theme"
      style={{
        fontFamily: "ui-sans-serif, system-ui, sans-serif",
        display: "grid",
        placeItems: "center",
        minHeight: "100vh",
        margin: 0,
        background: "#faf7f2",
        color: "#4a4038",
        textAlign: "center",
        padding: 24,
      }}
    >
      <div>
        <p style={{ fontSize: 18, marginBottom: 6 }}>
          {status === "connected" ? "Store connected" : "Connection failed"}
        </p>
        <p style={{ fontSize: 13, opacity: 0.7 }}>
          {closed ? "You can close this window and return to Karobar." : "Closing this window…"}
        </p>
        {closed ? (
          <p style={{ marginTop: 14 }}>
            <a href="/dashboard" style={{ color: "#8a4b2a", fontSize: 13 }}>
              Back to dashboard
            </a>
          </p>
        ) : null}
      </div>
    </main>
  );
}
