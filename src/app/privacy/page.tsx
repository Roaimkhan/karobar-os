import Link from "next/link";

/**
 * /privacy
 *
 * A real, public privacy policy, because Meta will not let an app leave
 * Development mode without one, and Development mode is what restricts
 * Instagram Login to accounts holding an app role. Without this page the
 * connect flow cannot be demonstrated to anyone but a tester.
 *
 * Written in plain language and kept accurate to what the app actually does.
 */
export const metadata = {
  title: "Privacy Policy — Karobarflow",
  description: "What Karobarflow stores, why, and how to delete it.",
};

const UPDATED = "12 December 2026";

export default function PrivacyPage() {
  return (
    <main className="min-h-screen bg-[#0b0d16] text-slate-200 px-5 py-14">
      <div className="mx-auto max-w-2xl">
        <Link href="/" className="text-xs text-indigo-300 hover:text-indigo-200">
          ← Karobarflow
        </Link>

        <h1 className="mt-6 text-2xl font-bold text-white">Privacy Policy</h1>
        <p className="mt-1 text-xs text-slate-500">Last updated {UPDATED}</p>

        <div className="mt-8 space-y-7 text-[13.5px] leading-relaxed text-slate-300">
          <section>
            <h2 className="text-sm font-semibold text-white">What Karobarflow is</h2>
            <p className="mt-2">
              Karobarflow is a listing assistant for small businesses. You upload a product
              photo and describe the product in your own words; the app writes listing copy,
              generates studio-style product images, and publishes them to a store you
              connect — Shopify and/or Instagram.
            </p>
          </section>

          <section>
            <h2 className="text-sm font-semibold text-white">What we store</h2>
            <ul className="mt-2 list-disc pl-5 space-y-1.5">
              <li>
                <strong className="text-white">Account information</strong>: the email address
                you sign in with, and the workspace it belongs to.
              </li>
              <li>
                <strong className="text-white">Product content</strong>: the photos you upload,
                the text you dictate or type, and the listing copy and images generated from
                them. Photos are stored in Amazon S3 (region ap-south-1) under a per-workspace
                prefix.
              </li>
              <li>
                <strong className="text-white">Connection tokens</strong>: when you connect
                Shopify or Instagram, the access token is encrypted with AES-256-GCM before it
                is written to the database. Tokens are never logged, never sent to the browser,
                and never included in a URL.
              </li>
              <li>
                <strong className="text-white">Operational records</strong>: which products
                were generated or published, and error records for failed operations so
                problems can be diagnosed.
              </li>
            </ul>
            <p className="mt-2">
              We do not collect your customers&apos; personal data, and we do not sell or
              share data with advertisers.
            </p>
          </section>

          <section>
            <h2 className="text-sm font-semibold text-white">Instagram and Meta data</h2>
            <p className="mt-2">
              When you connect an Instagram account we receive, through Meta&apos;s APIs: the
              Instagram account id, the username, the account type, and an access token that
              lets the app publish posts you approve. We use this only to publish the posts you
              explicitly confirm in the app. We do not read your followers, messages, or
              comments, and we do not post anything without an explicit confirmation step.
            </p>
            <p className="mt-2">
              Publishing uses Meta&apos;s Content Publishing API: an image is passed to Meta as
              a short-lived signed URL from our object storage, Meta fetches it, and the post
              is created on your account only after you press the publish button.
            </p>
          </section>

          <section>
            <h2 className="text-sm font-semibold text-white">Third parties we use</h2>
            <ul className="mt-2 list-disc pl-5 space-y-1.5">
              <li>Supabase — database and authentication</li>
              <li>Amazon Web Services (S3) — photo and generated-image storage</li>
              <li>Google Gemini — listing copy generation and image generation</li>
              <li>Shopify and Meta — the stores you choose to publish to</li>
            </ul>
          </section>

          <section>
            <h2 className="text-sm font-semibold text-white">Retention and deletion</h2>
            <p className="mt-2">
              Your content is kept for as long as your account exists. You can delete it at any
              time — see{" "}
              <Link href="/data-deletion" className="text-indigo-300 hover:text-indigo-200">
                data deletion
              </Link>
              . Disconnecting Instagram in the app revokes the stored token and stops all
              publishing immediately; you can also revoke access from Instagram itself under
              Settings → Website permissions → Apps and websites.
            </p>
          </section>

          <section>
            <h2 className="text-sm font-semibold text-white">Contact</h2>
            <p className="mt-2">
              Questions or requests:{" "}
              <a href="mailto:privacy@karobarflow.app" className="text-indigo-300 hover:text-indigo-200">
                privacy@karobarflow.app
              </a>
            </p>
          </section>
        </div>

        <p className="mt-10 text-[11px] text-slate-500">
          This page exists so the app can operate within Meta&apos;s and Shopify&apos;s
          platform requirements. It describes the current build of the software.
        </p>
      </div>
    </main>
  );
}
