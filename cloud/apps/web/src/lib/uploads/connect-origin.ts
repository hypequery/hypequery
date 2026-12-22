/** `security-headers.mjs`'s CONNECT_ORIGIN: anything else would make the CSP builder throw. */
const CONNECT_ORIGIN =
  /^(?:https:\/\/[a-z0-9-]+(?:\.[a-z0-9-]+)+(?::\d{1,5})?|http:\/\/(?:(?:[a-z0-9-]+\.)*localhost|127\.0\.0\.1)(?::\d{1,5})?)$/i;

/** `gcsBucketOrigin` from execution-contract, inlined to keep middleware light. */
function gcsBucketOrigin(bucket: string) {
  return bucket.includes(".")
    ? "https://storage.googleapis.com"
    : `https://${bucket}.storage.googleapis.com`;
}

/**
 * The bucket origin the browser POSTs uploads to, for the app's CSP
 * `connect-src`; null when uploads are off. Middleware reads it, so it
 * parses only the bucket variables and never throws: a bad value turns
 * uploads off in `uploadConfiguration` anyway.
 */
export function uploadConnectOrigin(
  environment: Readonly<Record<string, string | undefined>> = process.env,
): string | null {
  const origin = bucketOrigin(environment);
  return origin && CONNECT_ORIGIN.test(origin) ? origin : null;
}

function bucketOrigin(environment: Readonly<Record<string, string | undefined>>): string | null {
  const gcsBucket = environment.UPLOAD_GCS_BUCKET?.trim();
  if (gcsBucket) return gcsBucketOrigin(gcsBucket);
  const bucket = environment.UPLOAD_S3_BUCKET?.trim();
  if (!bucket) return null;
  const endpoint = environment.UPLOAD_S3_ENDPOINT?.trim();
  if (endpoint) {
    try {
      return new URL(endpoint).origin;
    } catch {
      return null;
    }
  }
  const region = environment.UPLOAD_S3_REGION?.trim() || environment.AWS_REGION?.trim();
  if (!region || !/^[a-z0-9.-]+$/.test(bucket) || !/^[a-z0-9-]+$/.test(region)) return null;
  // createPresignedPost's virtual-hosted URL.
  return `https://${bucket}.s3.${region}.amazonaws.com`;
}
