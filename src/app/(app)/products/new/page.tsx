import Link from "next/link";
import { requireTenant, requireStore } from "@/lib/tenancy";
import { geminiConfigured, GEMINI_IMAGE_MODEL } from "@/lib/gemini";
import { AppError } from "@/lib/errors";
import { NewProductWizard } from "./wizard";

export const dynamic = "force-dynamic";

export default async function NewProductPage() {
  const tenant = await requireTenant();

  let hasStore = true;
  try {
    await requireStore(tenant);
  } catch (err) {
    if (err instanceof AppError && err.code === "no_store") hasStore = false;
    else throw err;
  }

  const configured = geminiConfigured();

  if (!hasStore) {
    return (
      <div className="card">
        <h1>Connect a store first</h1>
        <p className="muted">Listings are created inside a Shopify store, so connect one before adding a product.</p>
        <Link href="/dashboard">
          <button type="button">Go to dashboard</button>
        </Link>
      </div>
    );
  }

  return (
    <>
      <p className="muted small">
        <Link href="/dashboard">← Dashboard</Link>
      </p>
      <h1>New product</h1>
      <p className="muted" style={{ maxWidth: 640, marginBottom: 22 }}>
        One photo and the real facts. The agents draft the listing and — when Gemini is configured —
        shoot studio photos from your picture. Nothing reaches your live storefront without your
        approval.
      </p>

      <NewProductWizard
        caps={{ geminiConfigured: configured, imageModel: configured ? GEMINI_IMAGE_MODEL : null }}
      />
    </>
  );
}
