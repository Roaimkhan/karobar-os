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

export default function DataDeletionPage() {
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
