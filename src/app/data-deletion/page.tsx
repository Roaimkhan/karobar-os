import Link from "next/link";

/**
 * /data-deletion
 *
 * Meta requires a documented way for a person to ask for their data to be
 * deleted before an app can go Live. This is that path, spelled out, plus the
 * in-app route that does it immediately.
 */
export const metadata = {
  title: "Data Deletion — Karobarflow",
  description: "How to delete your Karobarflow data and revoke connected accounts.",
};

export const dynamic = "force-dynamic";

/**
 * Meta's deletion callback answers with a URL containing `?code=…`; this page is
 * what that URL has to show. Reading the row is optional — the page is written to
 * be honest whether or not a code was supplied.
 */
async function lookupRequest(code: string): Promise<{ status: string; created_at: string } | null> {
  try {
    const { adminClient } = await import("@/lib/supabase/admin");
    const { data } = await adminClient()
      .from("deletion_requests" as never)
      .select("status, created_at")
      .eq("code", code)
      .maybeSingle();
    return (data as { status: string; created_at: string } | null) ?? null;
  } catch {
    return null;
  }
}

const STATUS_COPY: Record<string, string> = {
  received: "Received. We are matching this request to your workspace.",
  token_revoked:
    "Your Instagram connection has been revoked, so nothing can be published. Remaining content is being removed.",
  completed: "Completed. Your data has been deleted.",
};

export default async function DataDeletionPage({
  searchParams,
}: {
  searchParams?: Promise<{ code?: string }>;
}) {
  const code = (await searchParams)?.code ?? null;
  const request = code ? await lookupRequest(code) : null;

  return (
    <main className="min-h-screen bg-[#0b0d16] text-slate-200 px-5 py-14">
      <div className="mx-auto max-w-2xl">
        <Link href="/" className="text-xs text-indigo-300 hover:text-indigo-200">
          ← Karobarflow
        </Link>

        <h1 className="mt-6 text-2xl font-bold text-white">Delete your data</h1>
        <p className="mt-2 text-[13.5px] leading-relaxed text-slate-400">
          Two ways to remove your data. The first takes effect immediately.
        </p>

        {code && (
          <div className="mt-6 rounded-2xl border border-white/12 bg-white/[0.04] p-4">
            <p className="text-[10px] font-semibold tracking-[0.12em] uppercase text-slate-400">
              Deletion request status
            </p>
            <p className="mt-2 font-mono text-[13px] text-white">{code}</p>
            <p className="mt-1.5 text-[13px] leading-relaxed text-slate-300">
              {request
                ? (STATUS_COPY[request.status] ?? `Status: ${request.status}.`)
                : "No automated record matches this code yet. Email us with the code and we will trace it."}
            </p>
            {request && (
              <p className="mt-1 text-[11px] text-slate-500">
                Received {new Date(request.created_at).toUTCString()}
              </p>
            )}
          </div>
        )}

        <div className="mt-8 space-y-7 text-[13.5px] leading-relaxed text-slate-300">
          <section>
            <h2 className="text-sm font-semibold text-white">1. Disconnect a store (immediate)</h2>
            <p className="mt-2">
              Disconnecting revokes the stored access token and stops all publishing at once:
            </p>
            <ul className="mt-2 list-disc pl-5 space-y-1.5">
              <li>
                <strong className="text-white">Instagram</strong>: in the app, press the
                Instagram button in the header while it shows your username. You can also
                revoke it from Instagram itself under Settings → Website permissions → Apps and
                websites.
              </li>
              <li>
                <strong className="text-white">Shopify</strong>: press the store button in the
                header and choose Disconnect. You can also uninstall the app from your Shopify
                admin under Settings → Apps and sales channels.
              </li>
            </ul>
            <p className="mt-2">
              This deletes the stored token. Your product content stays until you ask for it to
              be removed (step 2), so you do not lose work by disconnecting.
            </p>
          </section>

          <section>
            <h2 className="text-sm font-semibold text-white">2. Delete everything</h2>
            <p className="mt-2">
              Email{" "}
              <a href="mailto:privacy@karobarflow.app" className="text-indigo-300 hover:text-indigo-200">
                privacy@karobarflow.app
              </a>{" "}
              from the address you signed up with, with the subject
              &ldquo;Delete my data&rdquo;. Include the workspace name shown in the app.
            </p>
            <p className="mt-2">
              We delete, within 30 days: your account and workspace, all uploaded and generated
              images in object storage, every product and preview record, and all stored
              connection tokens. We confirm by reply once it is done.
            </p>
            <p className="mt-2">
              Records we are required to keep for accounting or fraud prevention are retained
              in the minimum form the law requires, and nothing else.
            </p>
          </section>

          <section>
            <h2 className="text-sm font-semibold text-white">What we do not keep</h2>
            <p className="mt-2">
              We never receive your Instagram password, your Shopify password, or your
              customers&apos; personal data. Access is granted through the platform&apos;s own
              OAuth flow, and we only ever hold the resulting token — encrypted.
            </p>
          </section>

          <section>
            <h2 className="text-sm font-semibold text-white">Related</h2>
            <p className="mt-2">
              <Link href="/privacy" className="text-indigo-300 hover:text-indigo-200">
                Privacy policy
              </Link>{" "}
              — what is stored and why.
            </p>
          </section>
        </div>
      </div>
    </main>
  );
}
