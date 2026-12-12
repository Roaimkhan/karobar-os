import "server-only";

import {
  CopyObjectCommand,
  DeleteObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  PutObjectCommand,
  S3Client,
} from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";

/**
 * Object storage.
 *
 * AWS S3 in every environment — there is no second storage backend, so a path
 * written here is always an S3 object key. Keys are namespaced by org
 * (`<orgId>/...`), which is what makes the ownership checks meaningful.
 *
 * Credentials are server-only: the browser never sees them. Uploads and reads go
 * through short-lived presigned URLs.
 */

const REGION = process.env.AWS_REGION ?? "ap-south-1";
export const S3_BUCKET = process.env.AWS_S3_BUCKET ?? "";
const PREFIX = (process.env.AWS_S3_PREFIX ?? "").replace(/^\/+|\/+$/g, "");

export class StorageError extends Error {
  constructor(
    public code: string,
    message: string,
  ) {
    super(message);
  }
}

let client: S3Client | null = null;

export function storageConfigured(): boolean {
  return Boolean(
    process.env.AWS_ACCESS_KEY_ID?.trim() &&
      process.env.AWS_SECRET_ACCESS_KEY?.trim() &&
      S3_BUCKET.trim(),
  );
}

function s3(): S3Client {
  if (!storageConfigured()) {
    throw new StorageError(
      "storage_not_configured",
      "Object storage is not configured: set AWS_ACCESS_KEY_ID, AWS_SECRET_ACCESS_KEY and AWS_S3_BUCKET.",
    );
  }
  if (!client) {
    client = new S3Client({
      region: REGION,
      credentials: {
        accessKeyId: process.env.AWS_ACCESS_KEY_ID!.trim(),
        secretAccessKey: process.env.AWS_SECRET_ACCESS_KEY!.trim(),
      },
      // Only set when the bucket really is on a non-AWS endpoint; otherwise the
      // SDK would sign against the wrong host.
      ...(process.env.AWS_S3_ENDPOINT?.trim()
        ? { endpoint: process.env.AWS_S3_ENDPOINT.trim(), forcePathStyle: true }
        : {}),
    });
  }
  return client;
}

/** Stored key -> real key, respecting an optional folder prefix. */
export function objectKey(path: string): string {
  const clean = path.replace(/^\/+/, "");
  return PREFIX ? `${PREFIX}/${clean}` : clean;
}

/** Uploads bytes. Throws on failure: callers decide whether that is fatal. */
export async function putObject(params: {
  path: string;
  body: Buffer | Uint8Array;
  contentType: string;
  cacheControl?: string;
}): Promise<void> {
  try {
    await s3().send(
      new PutObjectCommand({
        Bucket: S3_BUCKET,
        Key: objectKey(params.path),
        Body: params.body,
        ContentType: params.contentType,
        CacheControl: params.cacheControl ?? "private, max-age=3600",
      }),
    );
  } catch (err) {
    throw new StorageError("upload_failed", err instanceof Error ? err.message : "The file could not be stored.");
  }
}

/** Reads an object. `contentType` comes back so Gemini gets the right mime. */
export async function getObject(path: string): Promise<{ body: Buffer; contentType: string }> {
  try {
    const res = await s3().send(new GetObjectCommand({ Bucket: S3_BUCKET, Key: objectKey(path) }));
    const bytes = await res.Body?.transformToByteArray();
    if (!bytes) throw new StorageError("object_missing", "The stored file could not be read.");
    return {
      body: Buffer.from(bytes),
      contentType: res.ContentType ?? "application/octet-stream",
    };
  } catch (err) {
    if (err instanceof StorageError) throw err;
    throw new StorageError("object_missing", "The stored file could not be read.");
  }
}

export async function objectExists(path: string): Promise<boolean> {
  try {
    await s3().send(new HeadObjectCommand({ Bucket: S3_BUCKET, Key: objectKey(path) }));
    return true;
  } catch {
    return false;
  }
}

export async function deleteObject(path: string): Promise<void> {
  try {
    await s3().send(new DeleteObjectCommand({ Bucket: S3_BUCKET, Key: objectKey(path) }));
  } catch {
    /* deletion is best-effort; a stale object is not worth failing a request */
  }
}

/**
 * Presigned GET URL. The bucket stays private — this is the only way anything in
 * it becomes readable, and it expires.
 */
export async function signedGetUrl(path: string, expiresIn = 3600): Promise<string> {
  return getSignedUrl(
    s3(),
    new GetObjectCommand({ Bucket: S3_BUCKET, Key: objectKey(path) }),
    { expiresIn },
  );
}

/** Presigned PUT for a direct browser upload: the file never touches the server. */
export async function signedPutUrl(params: {
  path: string;
  contentType: string;
  expiresIn?: number;
}): Promise<string> {
  return getSignedUrl(
    s3(),
    new PutObjectCommand({
      Bucket: S3_BUCKET,
      Key: objectKey(params.path),
      ContentType: params.contentType,
    }),
    { expiresIn: params.expiresIn ?? 900 },
  );
}

/** Server-side copy, e.g. moving an intake upload onto a product. */
export async function copyObject(fromPath: string, toPath: string): Promise<void> {
  try {
    await s3().send(
      new CopyObjectCommand({
        Bucket: S3_BUCKET,
        CopySource: `${S3_BUCKET}/${objectKey(fromPath)}`,
        Key: objectKey(toPath),
      }),
    );
  } catch (err) {
    throw new StorageError("copy_failed", err instanceof Error ? err.message : "The file could not be copied.");
  }
}
