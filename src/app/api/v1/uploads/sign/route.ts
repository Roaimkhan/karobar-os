import { NextResponse } from "next/server";
import { z } from "zod";

import { requireTenant, assertCanMutate } from "@/lib/tenancy";
import { toPublicError, AppError } from "@/lib/errors";
import { adminClient } from "@/lib/supabase/admin";

/**
 * POST /api/v1/uploads/sign
 *
 * Issues a short-lived signed upload URL scoped to the caller's org. The browser
 * uploads the photo directly to Storage — the file never passes through the app
 * server, and the path is namespaced by org so RLS/scoping stay meaningful.
 */
export const dynamic = "force-dynamic";

const Body = z.object({
  filename: z.string().trim().min(1).max(200),
  content_type: z.enum(["image/jpeg", "image/png", "image/webp", "image/avif"]),
  product_id: z.string().uuid().optional(),
});

export async function POST(req: Request) {
  const requestId = crypto.randomUUID();
  try {
    const tenant = await requireTenant();
    assertCanMutate(tenant);

    const parsed = Body.safeParse(await req.json().catch(() => null));
    if (!parsed.success) {
      throw new AppError("invalid_body", 422, parsed.error.issues[0]?.message ?? "Invalid upload request");
    }

    const ext =
      parsed.data.content_type === "image/png" ? "png"
      : parsed.data.content_type === "image/webp" ? "webp"
      : parsed.data.content_type === "image/avif" ? "avif"
      : "jpg";

    const folder = parsed.data.product_id
      ? `${tenant.orgId}/${parsed.data.product_id}/source`
      : `${tenant.orgId}/intake/${crypto.randomUUID()}`;
    const path = `${folder}/${crypto.randomUUID().slice(0, 8)}.${ext}`;

    const { data, error } = await adminClient()
      .storage.from("product-media")
      .createSignedUploadUrl(path, { upsert: false });

    if (error || !data) throw new AppError("sign_failed", 500, "Could not prepare the upload.");

    return NextResponse.json({
      data: {
        path,
        token: data.token,
        signed_url: data.signedUrl,
        max_bytes: 15 * 1024 * 1024,
      },
      request_id: requestId,
    });
  } catch (err) {
    const { status, body } = toPublicError(err, requestId);
    return NextResponse.json(body, { status });
  }
}
