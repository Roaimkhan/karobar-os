"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";

/**
 * Preview review + approval.
 *
 * Approval sends back the exact `revision_number` + `payload_hash` displayed
 * here. If the server disagrees (content changed since load), it refuses — a
 * merchant can never approve something they didn't see.
 */

export type PreviewView = {
  id: string;
  revision_number: number;
  payload_hash: string;
  listing: {
    title: string;
    description_html: string;
    tags: string[];
    seo_title: string;
    seo_description: string;
    rationale: string;
    missing_facts: string[];
  };
  listing_provider: string;
  image_status: "pending" | "ready" | "unavailable" | "failed";
  image_provider: string | null;
  image_note: string | null;
  image_urls: string[];
  status: string;
};

export function PreviewReview({
  productId,
  preview,
  geminiConfigured,
  imageModel,
  alreadyDrafted,
  shopifyAdminUrl,
}: {
  productId: string;
  preview: PreviewView | null;
  geminiConfigured: boolean;
  imageModel: string | null;
  alreadyDrafted: boolean;
  shopifyAdminUrl: string | null;
}) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [regenerating, setRegenerating] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<{ admin_url: string | null } | null>(null);

  async function regenerate() {
    setRegenerating(true);
    setError(null);
    try {
      const res = await fetch(`/api/v1/products/${productId}/preview`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "Idempotency-Key": crypto.randomUUID() },
        body: JSON.stringify({ force_regenerate: true }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json?.error?.message ?? "Could not regenerate.");
      router.refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not regenerate.");
    } finally {
      setRegenerating(false);
    }
  }

  async function approve() {
    if (!preview) return;
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/v1/products/previews/approve", {
        method: "POST",
        headers: { "Content-Type": "application/json", "Idempotency-Key": crypto.randomUUID() },
        body: JSON.stringify({
          preview_id: preview.id,
          revision_number: preview.revision_number,
          payload_hash: preview.payload_hash,
          confirm_draft_creation: true,
        }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json?.error?.message ?? "Approval failed.");

      const execution = json?.data?.execution;
      const shopify = execution?.shopify;

      if (shopify?.admin_url) {
        setResult({ admin_url: shopify.admin_url });
      } else if (execution?.status === "failed") {
        // The approval was recorded, but the Shopify write is permanently blocked.
        // Say so plainly instead of leaving the merchant on a "queued" promise.
        setError(
          `${execution.error ?? "Shopify did not accept the draft."} Reconnect the store, then approve again.`,
        );
      } else if (execution?.status === "queued") {
        setError("Shopify is busy, so the draft is queued and will retry automatically.");
      }
      router.refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Approval failed.");
    } finally {
      setBusy(false);
    }
  }

  if (!preview) {
    return (
      <div className="card">
        <h2>No draft yet</h2>
        <p className="muted">Generate a listing draft from your photo and facts.</p>
        {error ? <div className="err">{error}</div> : null}
        <button onClick={regenerate} disabled={regenerating}>
          {regenerating ? "Generating…" : "Generate draft"}
        </button>
      </div>
    );
  }

  const approved = preview.status === "approved";
  const studioImages = preview.image_urls.slice(1); // [0] is the merchant's own photo
  const ownPhoto = preview.image_urls[0];

  return (
    <>
      <div className="preview-head">
        <div>
          <h1 style={{ marginBottom: 4 }}>{preview.listing.title}</h1>
          <p className="muted small">
            Revision {preview.revision_number} ·{" "}
            {preview.listing_provider === "gemini" ? "copy by Gemini" : "copy from local template"} ·{" "}
            <span className="mono">{preview.payload_hash.slice(0, 12)}</span>
          </p>
        </div>
        <span className={`badge ${approved ? "ok" : "warn"}`}>{preview.status}</span>
      </div>

      {/* --- Images --- */}
      <div className="card">
        <h2>Images</h2>

        {preview.image_status === "ready" && preview.image_provider === "gemini" ? (
          <p className="okbox small" style={{ marginBottom: 14 }}>
            {preview.image_note} Review carefully — you are approving these exact images.
          </p>
        ) : preview.image_status === "unavailable" ? (
          <div className="notice" style={{ marginBottom: 14 }}>
            <strong>Studio photos are waiting on GEMINI_API_KEY.</strong>{" "}
            Your listing will use the photo you uploaded. Add the key to the server environment and
            restart — studio images then generate automatically, with no code change.
          </div>
        ) : preview.image_status === "failed" ? (
          <div className="err" style={{ marginBottom: 14 }}>{preview.image_note}</div>
        ) : null}

        <div className="img-grid">
          {ownPhoto ? (
            <figure className="img-cell">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={ownPhoto} alt="Your uploaded photo" />
              <figcaption>Your photo</figcaption>
            </figure>
          ) : null}
          {studioImages.map((url, i) => (
            <figure className="img-cell" key={url}>
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={url} alt={`Studio image ${i + 1}`} />
              <figcaption>
                {/* Studio images are only ever real model output; nothing else
                    is rendered in this grid. */}
                Gemini studio {i + 1}
              </figcaption>
            </figure>
          ))}
        </div>

        {!geminiConfigured ? (
          <p className="muted small" style={{ marginTop: 12 }}>
            Gemini is not configured on this server{imageModel ? "" : ""}. Once{" "}
            <code>GEMINI_API_KEY</code> is present, press <em>Regenerate</em> and studio images appear.
          </p>
        ) : null}
      </div>

      {/* --- Listing --- */}
      <div className="card">
        <h2>Listing</h2>
        <table>
          <tbody>
            <tr>
              <td className="muted" style={{ width: 160 }}>Title</td>
              <td><strong>{preview.listing.title}</strong></td>
            </tr>
            <tr>
              <td className="muted">Description</td>
              <td>
                <div
                  className="prose"
                  dangerouslySetInnerHTML={{ __html: sanitize(preview.listing.description_html) }}
                />
              </td>
            </tr>
            <tr>
              <td className="muted">Tags</td>
              <td className="mono small">{preview.listing.tags.join(", ") || "—"}</td>
            </tr>
            <tr>
              <td className="muted">SEO title</td>
              <td>{preview.listing.seo_title}</td>
            </tr>
            <tr>
              <td className="muted">SEO description</td>
              <td>{preview.listing.seo_description}</td>
            </tr>
          </tbody>
        </table>

        {preview.listing.rationale ? (
          <p className="muted small" style={{ marginTop: 12 }}>
            <strong>Why this draft:</strong> {preview.listing.rationale}
          </p>
        ) : null}

        {preview.listing.missing_facts?.length ? (
          <div className="notice" style={{ marginTop: 12 }}>
            <strong>Left out because you didn&apos;t supply them:</strong>{" "}
            {preview.listing.missing_facts.join(" · ")}
          </div>
        ) : null}
      </div>

      {/* --- Approval --- */}
      <div className="card">
        <h2>Approve</h2>
        {result?.admin_url || alreadyDrafted ? (
          <div className="okbox" style={{ marginBottom: 14 }}>
            Draft created in Shopify.{" "}
            {result?.admin_url || shopifyAdminUrl ? (
              <a href={result?.admin_url ?? shopifyAdminUrl ?? "#"} target="_blank" rel="noreferrer">
                Open it in Shopify Admin →
              </a>
            ) : null}
            <br />
            <span className="small">
              It is a <strong>draft</strong> — not visible to customers. Publishing is a separate step.
            </span>
          </div>
        ) : (
          <p className="muted small">
            Approving creates a <strong>DRAFT</strong> product in Shopify with these exact images and
            copy. Nothing goes live. You can review it in Shopify Admin before publishing.
          </p>
        )}

        {error ? <div className="err" style={{ marginBottom: 14 }}>{error}</div> : null}

        <div style={{ display: "flex", gap: 10, flexWrap: "wrap" }}>
          <button onClick={approve} disabled={busy || approved} className={approved ? "ghost" : undefined}>
            {busy ? "Creating draft…" : approved ? "Already approved" : "Approve & create Shopify draft"}
          </button>
          <button onClick={regenerate} disabled={regenerating || busy} className="ghost">
            {regenerating ? "Regenerating…" : "Regenerate"}
          </button>
          <Link href="/dashboard">
            <button type="button" className="ghost">Back to dashboard</button>
          </Link>
        </div>
      </div>
    </>
  );
}

/**
 * Defence in depth: server-side zod already rejected dangerous tags, but this
 * content is rendered as HTML, so allow only a tiny allowlist.
 */
function sanitize(html: string): string {
  const allowed = /^(p|ul|ol|li|strong|em|br|b|i|h3|h4)$/i;
  return html
    .replace(/<\/?([a-z0-9]+)([^>]*)>/gi, (match, tag: string, attrs: string) => {
      if (!allowed.test(tag)) return "";
      // strip every attribute — no on*, no style, no href
      return attrs.includes("/") ? `<${tag}/>` : match.startsWith("</") ? `</${tag}>` : `<${tag}>`;
    })
    .replace(/javascript:/gi, "");
}
