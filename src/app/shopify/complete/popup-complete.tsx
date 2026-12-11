"use client";

import { useEffect, useState } from "react";

/**
 * Posts a status message to the opener (origin-checked on both ends) and closes.
 *
 * SECURITY: only a status string and a validated shop domain are sent. No token,
 * no session data. The opener also verifies event.origin === its own origin.
 */
const MESSAGE_TYPE = "karobar:shopify";

export function PopupComplete({
  status,
  shop,
  reason,
}: {
  status: "connected" | "error";
  shop?: string | null;
  reason?: string;
}) {
  const [isPopup, setIsPopup] = useState(false);

  useEffect(() => {
    const hasOpener = Boolean(window.opener) && window.opener !== window;
    setIsPopup(hasOpener);

    if (!hasOpener) {
      // Opened directly — behave like a normal redirect.
      window.location.replace(
        status === "connected"
          ? `/dashboard?shopify_connected=1`
          : `/dashboard?shopify_error=${encodeURIComponent(reason ?? "install_error")}`,
      );
      return;
    }

    try {
      window.opener.postMessage(
        { type: MESSAGE_TYPE, status, shop: shop ?? null, reason: reason ?? null },
        window.location.origin, // never "*"
      );
    } catch {
      /* ignore */
    }

    const t = setTimeout(() => window.close(), 400);
    return () => clearTimeout(t);
  }, [status, shop, reason]);

  return (
    <main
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
          {isPopup ? "Closing this window…" : "Redirecting…"}
        </p>
      </div>
    </main>
  );
}
