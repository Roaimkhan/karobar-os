import { KeyIntake } from "./key-intake";

export const dynamic = "force-dynamic";

/**
 * Local setup page. Renders nothing useful unless key intake is enabled on the
 * server, so it is harmless to leave in the codebase.
 */
export default async function SetupPage({
  searchParams,
}: {
  searchParams: Promise<{ token?: string }>;
}) {
  const { token } = await searchParams;

  const enabled =
    (process.env.GEMINI_KEY_INTAKE ?? "").trim() === "1" &&
    !process.env.VERCEL &&
    !process.env.AWS_LAMBDA_FUNCTION_NAME;

  if (!enabled) {
    return (
      <main className="auth-shell">
        <div className="auth-card">
          <div className="card">
            <h1>Setup unavailable</h1>
            <p className="muted small">
              Key intake is switched off on this deployment. Set <code>GEMINI_API_KEY</code> in
              the environment instead — on Vercel that is Project → Settings → Environment
              Variables.
            </p>
          </div>
        </div>
      </main>
    );
  }

  if (!token) {
    return (
      <main className="auth-shell">
        <div className="auth-card">
          <div className="card">
            <h1>Link incomplete</h1>
            <p className="muted small">
              Open this page using the full link with the <code>?token=</code> parameter.
            </p>
          </div>
        </div>
      </main>
    );
  }

  return (
    <main className="auth-shell">
      <div className="auth-card">
        <div style={{ marginBottom: 20 }}>
          <div className="brand" style={{ fontSize: "1.35rem" }}>
            Karobar<span className="dot">.</span>OS
          </div>
          <p className="muted" style={{ marginTop: 8 }}>
            One-time local configuration.
          </p>
        </div>

        <div className="card">
          <h1>Add your Gemini key</h1>
          <p className="muted small" style={{ marginBottom: 16 }}>
            This writes the key into the server&apos;s <code>.env.local</code> so you don&apos;t
            have to edit a dotfile by hand.
          </p>
          <KeyIntake token={token} />
        </div>

        <p className="muted small" style={{ textAlign: "center" }}>
          This page only works on the local server and is disabled in production.
        </p>
      </div>
    </main>
  );
}
