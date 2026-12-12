import "server-only";

import { AppError } from "@/lib/errors";
import { adminClient } from "@/lib/supabase/admin";

/**
 * Creates the `products` row for a new listing.
 *
 * Factored out of POST /api/v1/products so the streaming run can create the same
 * record without an HTTP round trip. That round trip was the source of a real
 * bug: the endpoint answers `{ data: { product_id } }`, the client read
 * `data.id`, got `undefined`, and called `/products/undefined/preview`.
 *
 * The id returned here always comes from the INSERT. There is no path through
 * this function that returns a placeholder.
 */
export async function createDraftProductForTenant(params: {
  orgId: string;
  userId: string;
  titleHint: string;
  descriptionFacts?: string | null;
  materials?: string[];
  priceMinor: number;
  stockQuantity: number;
  weightGrams?: number;
  sourceImagePath?: string | null;
}): Promise<{ productId: string }> {
  const db = adminClient();

  // Store binding is looked up from the org, never accepted from the client.
  const { data: store, error: storeErr } = await db
    .from("stores")
    .select("id, shop_currency, connection_status")
    .eq("org_id", params.orgId)
    .order("created_at", { ascending: true })
    .limit(1)
    .maybeSingle();

  if (storeErr) throw new AppError("store_lookup_failed", 500, "Could not load the connected store.");

  // A store is OPTIONAL now. Instagram is a destination in its own right: a
  // merchant selling only through the feed has no Shopify store to bind to, and
  // refusing to create their product would make the Instagram flow impossible.
  // The column is nullable, and every Shopify write resolves the store itself and
  // fails with its own message if it is missing.
  const storeId = store?.id ?? null;

  const { data: product, error } = await db
    .from("products")
    .insert({
      org_id: params.orgId,
      store_id: storeId,
      status: "intake",
      title_hint: params.titleHint,
      description_facts: params.descriptionFacts ?? null,
      materials: params.materials ?? [],
      price_minor: params.priceMinor,
      currency: store?.shop_currency ?? null,
      weight_grams: params.weightGrams ?? null,
      stock_quantity: params.stockQuantity,
      created_by: params.userId,
    })
    .select("id")
    .single();

  if (error || !product?.id) {
    throw new AppError("product_create_failed", 500, "Could not create the product record.");
  }

  // The merchant's own photo is attached as the product's source image, so the
  // studio images are generated from it rather than from nothing.
  if (params.sourceImagePath) {
    await db.from("product_media").insert({
      org_id: params.orgId,
      product_id: product.id,
      kind: "source",
      storage_path: params.sourceImagePath,
      is_selected: true,
      created_by: params.userId,
    });
  }

  return { productId: product.id as string };
}
