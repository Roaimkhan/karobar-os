import { NextResponse } from "next/server";

import { requireTenant, assertCanMutate } from "@/lib/tenancy";
import { toPublicError, AppError } from "@/lib/errors";
import { putObject, storageConfigured } from "@/lib/storage/s3";

/**
 * POST /api/v1/uploads/put
 *
 * Fallback for the direct browser upload. The normal path is a presigned PUT
 * straight to S3, which keeps photo bytes off the function — but that call is
 * governed by the bucket's CORS policy, and a missing CORS block fails with an
 * opaque "failed to fetch" that looks like a broken app. When the direct PUT
 * fails, the client posts the file here and the server writes it with its own
 * credentials, so a browser-policy problem can never lose a merchant's photo.
 *
 * multipart/form-data: file, path
 */
export const dynamic = "force-dynamic";
export const maxDuration = 60;

const MAX_BYTES = 15 * 1024 * 1024;
const ALLOWED = new Set(["image/jpeg", "image/png", "image/webp", "image/avif"]);

export async function POST(req: Request) {
  const requestId = crypto.randomUUID();
  try {
    const tenant = await requireTenant();
    assertCanMutate(tenant);

    if (!storageConfigured()) {
      throw new AppError(
        "storage_not_configured",
        503,
        "Object storage is not configured on this deployment.",
      );
    }

    const form = await req.formData().catch(() => null);
    const file = form?.get("file");
    const path = String(form?.get("path") ?? "");

    if (!(file instanceof File)) {
      throw new AppError("invalid_body", 422, "No file was sent.");
    }
    if (!path || !path.startsWith(`${tenant.orgId}/`)) {
      throw new AppError("invalid_path", 422, "That upload path does not belong to this workspace.");
    }
    if (file.size > MAX_BYTES) {
      throw new AppError("file_too_large", 413, "That photo is larger than 15 MB.");
    }
    if (!ALLOWED.has(file.type)) {
      throw new AppError("unsupported_type", 415, "Use a JPEG, PNG, WebP or AVIF photo.");
    }

    await putObject({
      path,
      body: Buffer.from(await file.arrayBuffer()),
      contentType: file.type,
    });

    return NextResponse.json(
      { data: { path, size: file.size, via: "server" }, request_id: requestId },
      { headers: { "cache-control": "no-store" } },
    );
  } catch (err) {
    const { status, body } = toPublicError(err, requestId);
    return NextResponse.json(body, { status });
  }
}
