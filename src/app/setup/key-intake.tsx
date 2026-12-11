"use client";

import { useState } from "react";

/**
 * Local, token-gated Gemini key intake.
 *
 * The key travels browser → this app's own server → .env.local. It is never
 * stored in component state beyond the request, never logged, and never echoed
 * back. This page is disabled unless GEMINI_KEY_INTAKE=1 on the server.
 */
export function KeyIntake({ token }: { token: string }) {
  const [key, setKey] = useState("");
  const [state, setState] = useState<"idle" | "busy" | "done" | "error">("idle");
  const [message, setMessage] = useState<string | null>(null);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setState("busy");
    setMessage(null);

    const res = await fetch("/api/v1/admin/gemini-key", {
      method: "POST",
      headers: { "content-type": "application/json", "x-intake-token": token },
      body: JSON.stringify({ key: key.trim() }),
    });

    const data = await res.json().catch(() => ({}));

    if (!res.ok) {
      setState("error");
      setMessage(
        data.message ??
          (res.status === 401
            ? "This page's link is stale. Reopen it from the address I gave you."
            : "Something went wrong. Nothing was written."),
      );
      return;
    }

    setState("done");
    setKey(""); // drop it from memory
    setMessage(data.message ?? "Key saved.");
  }

  if (state === "done") {
    return (
      <div>
        <div className="okbox" style={{ marginBottom: 16 }}>
          <strong>Key saved to .env.local.</strong>
        </div>
        <p className="muted small">
          It is not active yet — the server caches env at boot. Tell me it&apos;s saved and I&apos;ll
          restart and verify it against the real API.
        </p>
      </div>
    );
  }

  return (
    <form onSubmit={submit}>
      <label htmlFor="gemini-key">Gemini API key</label>
      <input
        id="gemini-key"
        type="password"
        required
        autoComplete="off"
        spellCheck={false}
        placeholder="AIzaSy..."
        value={key}
        onChange={(e) => setKey(e.target.value)}
        style={{ marginBottom: 6, fontFamily: "ui-monospace, monospace" }}
      />
      <p className="muted small" style={{ marginBottom: 14 }}>
        Starts with <code>AIza</code>. Pasted once, written straight to the server&apos;s
        <code> .env.local</code>, never stored in this page or the browser.
      </p>

      {message ? (
        <div className="err" style={{ marginBottom: 14 }}>
          {message}
        </div>
      ) : null}

      <button type="submit" disabled={state === "busy" || key.trim().length < 20} style={{ width: "100%" }}>
        {state === "busy" ? "Saving…" : "Save key"}
      </button>
    </form>
  );
}
