import "server-only";

/**
 * Public (non-secret) auth configuration.
 *
 * Rule: this module may expose *feature flags* and a demo account's *email*,
 * but never a password, key, or token. Everything here is safe to serialise to
 * the browser and safe for the future mobile client (/api/v1/auth/config).
 *
 * The email magic-link flow is deliberately absent. Sign-in is email+password
 * (optionally Google OAuth), so a demo never depends on Supabase email delivery
 * or its rate limits.
 */

const DEMO_EMAIL = (process.env.DEMO_MERCHANT_EMAIL ?? "").trim().toLowerCase();

function nonEmpty(v: string | undefined): string {
  return (v ?? "").trim();
}

/**
 * The demo account is a REAL, unprivileged user that goes through the exact
 * same password sign-in path as any merchant: anon key, real session, RLS on.
 * Its credentials live in server env only (DEMO_MERCHANT_PASSWORD) and are
 * never sent to the browser — the client just presses a button and the server
 * performs the sign-in. It has no admin/service-role capability whatsoever.
 */
export function demoSignInEnabled(): boolean {
  if (nonEmpty(process.env.DEMO_SIGN_IN_ENABLED).toLowerCase() === "false") return false;
  return Boolean(DEMO_EMAIL && nonEmpty(process.env.DEMO_MERCHANT_PASSWORD));
}

export function demoMerchantEmail(): string | null {
  return demoSignInEnabled() ? DEMO_EMAIL : null;
}

/** Google is only offered when a client id/secret pair is configured. */
export function googleEnabled(): boolean {
  return Boolean(
    nonEmpty(process.env.GOOGLE_OAUTH_ENABLED).toLowerCase() !== "false" &&
      nonEmpty(process.env.NEXT_PUBLIC_GOOGLE_CLIENT_ID) &&
      nonEmpty(process.env.GOOGLE_CLIENT_SECRET),
  );
}

/**
 * Whether a brand-new signup still needs an email round-trip.
 * With Supabase's `mailer_autoconfirm` ON it does not — so the UI can promise
 * instant access honestly. Set this to "true" if you re-enable confirmation.
 */
export function emailConfirmationRequired(): boolean {
  return nonEmpty(process.env.AUTH_REQUIRE_EMAIL_CONFIRMATION).toLowerCase() === "true";
}

export type PublicAuthConfig = {
  emailPassword: true;
  google: boolean;
  demo: boolean;
  demoEmail: string | null;
  emailConfirmationRequired: boolean;
};

export function publicAuthConfig(): PublicAuthConfig {
  return {
    emailPassword: true,
    google: googleEnabled(),
    demo: demoSignInEnabled(),
    demoEmail: demoMerchantEmail(),
    emailConfirmationRequired: emailConfirmationRequired(),
  };
}
