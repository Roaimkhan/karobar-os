import Link from "next/link";
import { notFound } from "next/navigation";

import { requireTenant } from "@/lib/tenancy";
import { adminClient } from "@/lib/supabase/admin";
import { signPaths } from "@/lib/previews";
import { geminiConfigured, GEMINI_IMAGE_MODEL } from "@/lib/gemini";
import { PreviewReview, type PreviewView } from "./review";

export const dynamic = "force-dynamic";

export default async function ProductPage({ params }: { params: Promise<{ id: string }> }) {
  const tenant = await requireTenant();
  const { id } = await params;
  const db = adminClient();

  // Scoped by org at the query level — a guessed id from another tenant is a 404.
  const { data: product } = await db
    .from("products")
    .select("id, org_id, title_hint, category, status, shopify_admin_url, shopify_product_id, published_at, price_minor, currency")
    .eq("id", id)
    .eq("org_id", tenant.orgId)
    .maybeSingle();

  if (!product) notFound();

  const { data: previewRow } = await db
    .from("product_previews")
    .select(
      "id, revision_number, payload_hash, listing, listing_provider, staged_image_paths, image_status, image_provider, image_note, status",
    )
    .eq("product_id", id)
    .eq("org_id", tenant.orgId)
    .order("revision_number", { ascending: false })
    .limit(1)
    .maybeSingle();

  const imageUrls = previewRow ? await signPaths(previewRow.staged_image_paths ?? []) : [];

  const preview: PreviewView | null = previewRow
    ? {
        id: previewRow.id,
        revision_number: previewRow.revision_number,
        payload_hash: previewRow.payload_hash,
        listing: previewRow.listing as unknown as PreviewView["listing"],
        listing_provider: previewRow.listing_provider,
        image_status: previewRow.image_status as PreviewView["image_status"],
        image_provider: previewRow.image_provider,
        image_note: previewRow.image_note,
        image_urls: imageUrls,
        status: previewRow.status,
      }
    : null;

  const configured = geminiConfigured();

  return (
    <>
      <p className="muted small">
        <Link href="/dashboard">← Dashboard</Link>
        {product.category ? <span> · {product.category}</span> : null}
      </p>

      <PreviewReview
        productId={product.id}
        preview={preview}
        geminiConfigured={configured}
        imageModel={configured ? GEMINI_IMAGE_MODEL : null}
        alreadyDrafted={Boolean(product.shopify_product_id)}
        shopifyAdminUrl={product.shopify_admin_url}
        isPublished={product.status === "published" || Boolean(product.published_at)}
      />
    </>
  );
}
