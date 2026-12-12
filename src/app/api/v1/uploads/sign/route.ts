import { NextResponse } from "next/server";
import { z } from "zod";

import { requireTenant, assertCanMutate } from "@/lib/tenancy";
import { toPublicError, AppError } from "@/lib/errors";
import { signedPutUrl, storageConfigured } from "@/lib/storage/s3";

/**
 * POST /api/v1/uploads/sign
 *
 * Issues a short-lived presigned PUT to S3, scoped to the caller's org. The
 * browser uploads straight to the bucket — the file never passes through the app
 * server — and the key is namespaced by org so ownership checks stay meaningful.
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

    if (!storageConfigured()) {
      throw new AppError("storage_not_configured", 503, "Object storage is not configured on this deployment.");
    }

    const signedUrl = await signedPutUrl({ path, contentType: parsed.data.content_type });

    return NextResponse.json({
      data: {
        path,
        token: null, // presigned PUT carries its own authorisation
        signed_url: signedUrl,
        headers: { "Content-Type": parsed.data.content_type },
        max_bytes: 15 * 1024 * 1024,
      },
      request_id: requestId,
    });
  } catch (err) {
    const { status, body } = toPublicError(err, requestId);
    return NextResponse.json(body, { status });
  }
}
