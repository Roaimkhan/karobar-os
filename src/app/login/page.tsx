import "@/app/globals.css";
import { LoginForm } from "./login-form";
import { publicAuthConfig } from "@/lib/auth/public-config";

export const dynamic = "force-dynamic";

export default async function LoginPage({
  searchParams,
}: {
  searchParams: Promise<{ next?: string; error?: string }>;
}) {
  const { next, error } = await searchParams;
  const config = publicAuthConfig();

  // Only surface a known, generic reason — never an upstream auth message.
  const initialError =
    error === "link_expired"
      ? "That sign-in link is no longer valid. Sign in with your password instead."
      : error === "oauth_failed"
        ? "Google sign-in didn't complete. Try again or use your password."
        : undefined;

  return (
    <main className="auth-shell app-theme">
      <div className="auth-card">
        <div style={{ marginBottom: 22 }}>
          <div className="brand" style={{ fontSize: "1.35rem" }}>
            Karobar<span className="dot">.</span>OS
          </div>
          <p className="muted" style={{ marginTop: 8 }}>
            Autonomous Shopify operations for small workshops and solo artisans.
          </p>
        </div>

        <div className="card">
          <h1>Sign in</h1>
          <p className="muted small" style={{ marginBottom: 18 }}>
            Email and password. No waiting on a verification email.
          </p>
          <LoginForm config={config} next={next} initialError={initialError} />
        </div>

        <p className="muted small" style={{ textAlign: "center" }}>
          Your product photos and store data stay in your own workspace.
        </p>
      </div>
    </main>
  );
}
