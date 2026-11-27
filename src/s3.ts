import { S3Client } from "bun";

import { CliError } from "./errors";

export interface S3Credentials {
  accessKeyId: string;
  secretAccessKey: string;
  region: string;
}

export function s3Credentials(
  env: Record<string, string | undefined> = process.env,
): S3Credentials {
  const { AWS_ACCESS_KEY_ID, AWS_SECRET_ACCESS_KEY, AWS_REGION } = env;
  if (!AWS_ACCESS_KEY_ID || !AWS_SECRET_ACCESS_KEY) {
    throw new CliError(
      "S3 upload requires AWS_ACCESS_KEY_ID and AWS_SECRET_ACCESS_KEY environment variables",
    );
  }
  return {
    accessKeyId: AWS_ACCESS_KEY_ID,
    secretAccessKey: AWS_SECRET_ACCESS_KEY,
    region: AWS_REGION || "us-east-1",
  };
}

// Codes that mean no upload can succeed. Anything else passes — notably
// AccessDenied, which a put-only role gets for listing even though its creds are valid.
const FATAL_CODES = new Set([
  "InvalidAccessKeyId",
  "SignatureDoesNotMatch",
  "NoSuchBucket",
  "PermanentRedirect",
  "AuthorizationHeaderMalformed",
]);

export type S3Preflight = (bucket: string, creds: S3Credentials) => Promise<void>;

/**
 * Read-only check that catches bad keys, a wrong bucket, or a wrong region before
 * any Tinify credit is spent. It cannot prove write permission: S3 has no dry-run,
 * so that is left to the first real upload (see compressFiles).
 */
export async function preflightS3(
  bucket: string,
  creds: S3Credentials,
  list: (bucket: string, creds: S3Credentials) => Promise<unknown> = (name, credentials) =>
    new S3Client({ ...credentials, bucket: name }).list({ maxKeys: 1 }),
): Promise<void> {
  try {
    await list(bucket, creds);
  } catch (err) {
    const { code, message } = err as { code?: string; message?: string };
    if (code && FATAL_CODES.has(code)) {
      throw new CliError(`S3 preflight failed for bucket "${bucket}": ${code} — ${message}`);
    }
  }
}
