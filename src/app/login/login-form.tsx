"use client";

import { useActionState, useState } from "react";

import { createClient } from "@/lib/supabase/client";
import type { PublicAuthConfig } from "@/lib/auth/public-config";
import {
  signInWithPasswordAction,
  signUpAction,
  demoSignInAction,
} from "@/app/auth-actions";

/**
 * Sign-in. Three paths, none of which touch email delivery:
 *   1. email + password  (instant, the primary path)
 *   2. Demo Merchant     (server-side password sign-in for the seeded demo user)
 *   3. Google OAuth      (only rendered when the project has it configured)
 *
 * The browser holds only the anon key. Every session is a normal Supabase
 * session, so RLS and requireTenant() apply unchanged.
 */
export function LoginForm({
  config,
  next,
  initialError,
}: {
  config: PublicAuthConfig;
  next?: string;
  initialError?: string;
}) {
  const [mode, setMode] = useState<"signin" | "signup">("signin");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");

  const action = mode === "signin" ? signInWithPasswordAction : signUpAction;
  const [state, formAction, pending] = useActionState(action, undefined);
  const [demoState, demoAction, demoPending] = useActionState(demoSignInAction, undefined);

  async function google() {
    const supabase = createClient();
    const origin = window.location.origin;
    const redirectTo = `${origin}/auth/callback${next ? `?next=${encodeURIComponent(next)}` : ""}`;
    await supabase.auth.signInWithOAuth({ provider: "google", options: { redirectTo } });
  }

  const busy = pending || demoPending;
  const error = state?.error ?? demoState?.error ?? initialError;

  return (
    <div>
      {/* --- Demo merchant ------------------------------------------------ */}
      {config.demo ? (
        <form action={demoAction} style={{ marginBottom: 18 }}>
          {next ? <input type="hidden" name="next" value={next} /> : null}
          <button
            type="submit"
            className="ghost"
            disabled={busy}
            style={{ width: "100%", padding: "11px 16px", fontWeight: 600 }}
          >
            {demoPending ? "Opening demo workspace…" : "▶  Continue as Demo Merchant"}
          </button>
          <p className="muted small" style={{ marginTop: 8, textAlign: "center" }}>
            Signs in to a prepared workspace with a store and products, instantly.
            {config.demoEmail ? (
              <>
                {" "}Demo account: <code>{config.demoEmail}</code>
              </>
            ) : null}
          </p>
        </form>
      ) : null}

      {config.demo ? (
        <div
          className="muted small"
          style={{ display: "flex", alignItems: "center", gap: 10, margin: "4px 0 16px" }}
        >
          <span style={{ flex: 1, height: 1, background: "var(--line, #e5ded3)" }} />
          or use your own account
          <span style={{ flex: 1, height: 1, background: "var(--line, #e5ded3)" }} />
        </div>
      ) : null}

      {/* --- Email + password --------------------------------------------- */}
      <form action={formAction}>
        {next ? <input type="hidden" name="next" value={next} /> : null}
        <label htmlFor="email">Email address</label>
        <input
          id="email"
          name="email"
          type="email"
          required
          autoComplete="email"
          placeholder="you@workshop.pk"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          style={{ marginBottom: 12 }}
        />

        <label htmlFor="password">Password</label>
        <input
          id="password"
          name="password"
          type="password"
          required
          minLength={8}
          autoComplete={mode === "signin" ? "current-password" : "new-password"}
          placeholder={mode === "signin" ? "Your password" : "At least 8 characters"}
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          style={{ marginBottom: 14 }}
        />

        {error ? (
          <div className="err" style={{ marginBottom: 14 }}>
            {error}
          </div>
        ) : null}

        <button
          type="submit"
          disabled={busy || !email.includes("@") || password.length < 8}
          style={{ width: "100%" }}
        >
          {pending
            ? mode === "signin"
              ? "Signing in…"
              : "Creating account…"
            : mode === "signin"
              ? "Sign in"
              : "Create account"}
        </button>

        <p className="muted small" style={{ marginTop: 12, textAlign: "center" }}>
          {mode === "signin" ? (
            <>
              New here?{" "}
              <button
                type="button"
                className="linkish"
                onClick={() => setMode("signup")}
                style={{ background: "none", border: 0, padding: 0, color: "inherit", textDecoration: "underline", cursor: "pointer", font: "inherit" }}
              >
                Create an account
              </button>
            </>
          ) : (
            <>
              Already have an account?{" "}
              <button
                type="button"
                className="linkish"
                onClick={() => setMode("signin")}
                style={{ background: "none", border: 0, padding: 0, color: "inherit", textDecoration: "underline", cursor: "pointer", font: "inherit" }}
              >
                Sign in
              </button>
            </>
          )}
        </p>

        {config.emailConfirmationRequired && mode === "signup" ? (
          <p className="muted small" style={{ textAlign: "center" }}>
            This project still requires email confirmation. Sign in is instant once the
            address is confirmed.
          </p>
        ) : null}
      </form>

      {/* --- Google ------------------------------------------------------- */}
      {config.google ? (
        <>
          <div
            className="muted small"
            style={{ display: "flex", alignItems: "center", gap: 10, margin: "16px 0" }}
          >
            <span style={{ flex: 1, height: 1, background: "var(--line, #e5ded3)" }} />
            or
            <span style={{ flex: 1, height: 1, background: "var(--line, #e5ded3)" }} />
          </div>
          <button type="button" className="ghost" onClick={google} disabled={busy} style={{ width: "100%" }}>
            Continue with Google
          </button>
        </>
      ) : null}
    </div>
  );
}
