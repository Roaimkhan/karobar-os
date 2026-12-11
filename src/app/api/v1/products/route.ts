import { NextResponse } from "next/server";
import { z } from "zod";

import { requireTenant, requireStore, assertCanMutate } from "@/lib/tenancy";
import { toPublicError, AppError } from "@/lib/errors";
import { adminClient } from "@/lib/supabase/admin";
import { withIdempotency } from "@/lib/idempotency";
import { canonicalize } from "@/lib/crypto";

/**
 * POST /api/v1/products
 *
 * Step 1 of the loop: merchant supplies ONE photo (already uploaded to Storage
 * via a signed upload URL) plus real product facts.
 *
 * Facts are stored exactly as given. Nothing is inferred, defaulted, or enriched
 * here — the AI's job is copy, not invention.
 *
 * Headers: Idempotency-Key (required)
 */
export const dynamic = "force-dynamic";

const Body = z.object({
  title_hint: z.string().trim().min(3).max(140),
  category: z.string().trim().max(80).optional(),
  notes: z.string().trim().max(4000).optional(),
  description_facts: z.string().trim().max(4000).optional(),
  materials: z.array(z.string().trim().min(1).max(60)).max(20).default([]),
  certifications: z.array(z.string().trim().min(1).max(60)).max(10).default([]),
  price_minor: z.number().int().nonnegative().max(1_000_000_000).optional(),
  currency: z.string().trim().length(3).optional(),
  sku: z.string().trim().max(64).optional(),
  weight_grams: z.number().int().positive().max(1_000_000).optional(),
  stock_quantity: z.number().int().nonnegative().max(10_000_000).optional(),
  variants: z
    .array(
      z.object({
        name: z.string().trim().min(1).max(60),
        options: z.array(z.string().trim().min(1).max(60)).max(10).default([]),
        priceMinor: z.number().int().nonnegative().optional(),
        sku: z.string().trim().max(64).optional(),
      }),
    )
    .max(20)
    .default([]),
  /** Storage path of the merchant's uploaded photo: {org}/{product}/source/... */
  source_image_path: z.string().trim().min(8).max(400),
  store_id: z.string().uuid().optional(),
});

export async function POST(req: Request) {
  const requestId = crypto.randomUUID();
  try {
    const tenant = await requireTenant();
    assertCanMutate(tenant);

    const store = await requireStore(tenant, undefined);

    const raw = await req.json().catch(() => null);
    const parsed = Body.safeParse(raw);
    if (!parsed.success) {
      throw new AppError("invalid_body", 422, parsed.error.issues[0]?.message ?? "Invalid product details");
    }
    const input = parsed.data;

    // The photo path must live under this tenant's prefix — a client cannot
    // point at another workspace's object.
    if (!input.source_image_path.startsWith(`${tenant.orgId}/`)) {
      throw new AppError("invalid_image_path", 422, "That photo does not belong to this workspace.");
    }
    if (input.store_id && input.store_id !== store.id) {
      throw new AppError("invalid_store", 422, "That store does not belong to this workspace.");
    }

    const outcome = await withIdempotency({
      key: req.headers.get("idempotency-key"),
      orgId: tenant.orgId,
      userId: tenant.userId,
      endpoint: "POST /api/v1/products",
      payload: input,
      execute: async () => {
        const db = adminClient();

        const { data: product, error } = await db
          .from("products")
          .insert({
            org_id: tenant.orgId,
            store_id: store.id,
            status: "intake",
            title_hint: input.title_hint,
            category: input.category ?? null,
            notes: input.notes ?? null,
            description_facts: input.description_facts ?? null,
            materials: input.materials,
            certifications: input.certifications,
            price_minor: input.price_minor ?? null,
            currency: input.currency ?? store.shop_currency ?? null,
            sku: input.sku ?? null,
            weight_grams: input.weight_grams ?? null,
            stock_quantity: input.stock_quantity ?? null,
            variants: input.variants as never,
            created_by: tenant.userId,
          })
          .select("id")
          .single();

        if (error || !product) {
          throw new AppError("product_create_failed", 500, "Could not save the product.");
        }

        // Confirm the uploaded object actually exists before promising a preview.
        const { data: obj } = await db.storage.from("product-media").list(
          input.source_image_path.split("/").slice(0, -1).join("/"),
          { search: input.source_image_path.split("/").pop() ?? "" },
        );
        if (!obj?.length) {
          throw new AppError("source_image_missing", 422, "The uploaded photo was not found in storage.");
        }

        await db.from("product_media").insert({
          org_id: tenant.orgId,
          product_id: product.id,
          kind: "source",
          storage_path: input.source_image_path,
          is_selected: true,
          created_by: tenant.userId,
        });

        await db.from("audit_log").insert({
          org_id: tenant.orgId,
          actor_type: "user",
          actor_id: tenant.userId,
          action: "product.created",
          entity_type: "product",
          entity_id: product.id,
          after: {
            title_hint: input.title_hint,
            category: input.category ?? null,
            facts_supplied: {
              materials: input.materials.length,
              price: input.price_minor != null,
              weight: input.weight_grams != null,
              stock: input.stock_quantity != null,
              variants: input.variants.length,
            },
          },
          metadata: { request_id: requestId, hash: canonicalize(input).slice(0, 80) },
        });

        const body = { data: { product_id: product.id }, request_id: requestId };
        return { status: 201, body, value: body };
      },
    });

    if (outcome.replayed) {
      return NextResponse.json(outcome.body, { status: outcome.status, headers: { "Idempotent-Replay": "true" } });
    }
    return NextResponse.json(outcome.result, { status: 201, headers: { "X-Request-Id": requestId } });
  } catch (err) {
    const { status, body } = toPublicError(err, requestId);
    return NextResponse.json(body, { status });
  }
}

/**
 * GET /api/v1/products?resume=1
 *
 * `resume=1` returns the newest product together with its latest preview and
 * freshly signed image URLs. The agent surface calls this on mount so a merchant
 * who opened the dashboard and came back finds the listing and studio images
 * still there — regenerating them costs image credits.
 */
export async function GET(req: Request) {
  const requestId = crypto.randomUUID();
  try {
    const tenant = await requireTenant();
    const db = adminClient();
    const resume = new URL(req.url).searchParams.get("resume") === "1";

    const { data, error } = await db
      .from("products")
      .select("id, title_hint, category, status, shopify_product_id, shopify_admin_url, created_at")
      .eq("org_id", tenant.orgId)
      .order("created_at", { ascending: false })
      .limit(50);

    if (error) throw new AppError("list_failed", 500, "Could not list products");
    if (!resume) return NextResponse.json({ data: data ?? [], request_id: requestId });

    const latest = (data ?? [])[0];
    if (!latest) return NextResponse.json({ data: { product: null }, request_id: requestId });

    const { data: preview } = await db
      .from("product_previews")
      .select("staged_image_paths, image_status, listing")
      .eq("product_id", latest.id)
      .eq("org_id", tenant.orgId)
      .order("revision_number", { ascending: false })
      .limit(1)
      .maybeSingle();

    // Bucket is private: re-sign on every load instead of trusting stored URLs.
    const paths = (preview?.staged_image_paths as string[] | null) ?? [];
    let imageUrls: string[] = [];
    if (paths.length) {
      const { signPaths } = await import("@/lib/previews");
      imageUrls = await signPaths(paths);
    }

    return NextResponse.json(
      { data: { product: latest, image_urls: imageUrls, listing: preview?.listing ?? null }, request_id: requestId },
      { headers: { "cache-control": "no-store" } },
    );
  } catch (err) {
    const { status, body } = toPublicError(err, requestId);
    return NextResponse.json(body, { status });
  }
}
