import { S3Client } from "@aws-sdk/client-s3";
import { createPresignedPost } from "@aws-sdk/s3-presigned-post";
import { metadataServerAccessToken } from "@hypequery-app/execution-contract/gcp-kms";
import {
  iamBlobSigner,
  signedGcsPostPolicy,
  type BlobSigner,
} from "@hypequery-app/execution-contract/gcs";

import type { S3UploadConfiguration, UploadConfiguration } from "./config";

export type PresignedUpload = {
  readonly url: string;
  readonly fields: Readonly<Record<string, string>>;
  readonly expiresAt: string;
};

let client: { key: string; client: S3Client } | undefined;

let signer: BlobSigner | undefined;

function s3(configuration: S3UploadConfiguration) {
  const key = `${configuration.region}|${configuration.endpoint ?? ""}`;
  if (client?.key !== key) {
    client = {
      key,
      client: new S3Client({
        region: configuration.region,
        ...(configuration.endpoint
          ? { endpoint: configuration.endpoint, forcePathStyle: true }
          : {}),
        ...(configuration.credentials ? { credentials: configuration.credentials } : {}),
      }),
    };
  }
  return client.client;
}

/**
 * Decision 0023: a short-lived POST whose policy fixes the key and caps the
 * size, so the browser uploads straight to the bucket and never through the
 * web tier. On Google Cloud the web service account signs it with IAM.
 */
export async function presignUpload(
  configuration: UploadConfiguration,
  objectKey: string,
  sizeBytes: number,
): Promise<PresignedUpload> {
  const max = Math.min(sizeBytes, configuration.limits.maxFileBytes);
  const expiresAt = new Date(Date.now() + configuration.postExpiresSeconds * 1000).toISOString();
  if (configuration.provider === "gcs") {
    signer ??= iamBlobSigner({ accessToken: metadataServerAccessToken() });
    const post = await signedGcsPostPolicy(signer, {
      bucket: configuration.bucket,
      key: objectKey,
      maxBytes: max,
      expiresInSeconds: configuration.postExpiresSeconds,
    });
    return { url: post.url, fields: post.fields, expiresAt };
  }
  const post = await createPresignedPost(s3(configuration), {
    Bucket: configuration.bucket,
    Key: objectKey,
    Conditions: [
      ["eq", "$key", objectKey],
      ["content-length-range", 1, max],
    ],
    Expires: configuration.postExpiresSeconds,
  });
  return {
    url: post.url,
    fields: post.fields,
    expiresAt,
  };
}
