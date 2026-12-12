import { NextResponse } from "next/server";

import { requireTenant } from "@/lib/tenancy";
import { toPublicError } from "@/lib/errors";
import {
  S3_BUCKET,
  deleteObject,
  putObject,
  getObject,
  signedGetUrl,
  storageConfigured,
} from "@/lib/storage/s3";

/**
 * GET /api/v1/storage/health
 *
 * One request that answers "is object storage actually working?" — the question
 * that costs an hour when the only symptom is an upload that silently fails.
 *
 * It writes a tiny object, reads it back, signs a URL for it and deletes it, so
 * a pass means the bucket, the region, the credentials and the IAM policy all
 * line up. The key names no values: bucket, region and the error, never secrets.
 */
export const dynamic = "force-dynamic";

export async function GET() {
  const requestId = crypto.randomUUID();
  try {
    const tenant = await requireTenant();

    const report: {
      configured: boolean;
      bucket: string;
      region: string;
      prefix: string | null;
      write: boolean;
      read: boolean;
      sign: boolean;
      error?: string;
    } = {
      configured: storageConfigured(),
      bucket: S3_BUCKET || "(unset)",
      region: process.env.AWS_REGION ?? "(unset)",
      prefix: process.env.AWS_S3_PREFIX ?? null,
      write: false,
      read: false,
      sign: false,
    };

    if (!report.configured) {
      return NextResponse.json(
        {
          data: report,
          error: {
            code: "storage_not_configured",
            message: "Set AWS_REGION, AWS_S3_BUCKET, AWS_ACCESS_KEY_ID and AWS_SECRET_ACCESS_KEY, then redeploy.",
          },
          request_id: requestId,
        },
        { status: 503 },
      );
    }

    // Scoped to the caller's org so the probe never writes into another tenant's
    // space, and cleaned up either way.
    const path = `${tenant.orgId}/_health/${Date.now()}-${requestId.slice(0, 8)}.txt`;
    const body = Buffer.from(`karobar storage probe ${new Date().toISOString()}`);

    try {
      await putObject({ path, body, contentType: "text/plain" });
      report.write = true;
    } catch (err) {
      report.error = err instanceof Error ? err.message : "write failed";
      return NextResponse.json({ data: report, request_id: requestId }, { status: 500 });
    }

    try {
      const back = await getObject(path);
      report.read = back.body.equals(body);
    } catch (err) {
      report.error = err instanceof Error ? err.message : "read failed";
    }

    try {
      const url = await signedGetUrl(path, 60);
      report.sign = Boolean(url.includes("X-Amz-Signature"));
    } catch (err) {
      report.error = report.error ?? (err instanceof Error ? err.message : "signing failed");
    }

    await deleteObject(path);

    const ok = report.write && report.read && report.sign;
    return NextResponse.json({ data: report, request_id: requestId }, { status: ok ? 200 : 500 });
  } catch (err) {
    const { status, body } = toPublicError(err, requestId);
    return NextResponse.json(body, { status });
  }
}
