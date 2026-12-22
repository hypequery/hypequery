import {
  DeleteObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  S3Client,
} from "@aws-sdk/client-s3";
import { clickHouseString, type UploadSource } from "@hypequery/onboard-engine/csv-mapping";
import type { IngestS3Configuration } from "./configuration.js";

/** The uploaded files, as the worker reads and deletes them. */
export interface UploadObjects {
  /** The first `bytes` bytes, or null when the object doesn't exist. */
  readStart(key: string, bytes: number): Promise<Uint8Array | null>;
  exists(key: string): Promise<boolean>;
  /** Idempotent: deleting a missing object succeeds. */
  delete(key: string): Promise<void>;
}

/** An S3 failure the file itself caused: the object is gone. */
function isMissing(error: unknown) {
  const e = error as { name?: string; $metadata?: { httpStatusCode?: number } } | null;
  return e?.name === "NoSuchKey" || e?.name === "NotFound" || e?.$metadata?.httpStatusCode === 404;
}

export function createUploadObjects(configuration: IngestS3Configuration): UploadObjects {
  const client = new S3Client({
    region: configuration.region,
    ...(configuration.endpoint ? { endpoint: configuration.endpoint, forcePathStyle: true } : {}),
    ...(configuration.credentials ? { credentials: configuration.credentials } : {}),
  });
  const Bucket = configuration.bucket;
  return {
    async readStart(key, bytes) {
      try {
        const result = await client.send(
          new GetObjectCommand({ Bucket, Key: key, Range: `bytes=0-${bytes - 1}` }),
        );
        return result.Body ? await result.Body.transformToByteArray() : new Uint8Array();
      } catch (error) {
        if (isMissing(error)) return null;
        throw error;
      }
    },
    async exists(key) {
      try {
        await client.send(new HeadObjectCommand({ Bucket, Key: key }));
        return true;
      } catch (error) {
        if (isMissing(error)) return false;
        throw error;
      }
    },
    async delete(key) {
      try {
        await client.send(new DeleteObjectCommand({ Bucket, Key: key }));
      } catch (error) {
        if (!isMissing(error)) throw error;
      }
    },
  };
}

/** The object's URL as ClickHouse fetches it. Each path segment is encoded. */
export function uploadObjectUrl(configuration: IngestS3Configuration, key: string) {
  const path = key.split("/").map(encodeURIComponent).join("/");
  const endpoint = configuration.clickhouseEndpoint ?? configuration.endpoint;
  if (endpoint)
    return `${endpoint.replace(/\/+$/, "")}/${encodeURIComponent(configuration.bucket)}/${path}`;
  return `https://${configuration.bucket}.s3.${configuration.region}.amazonaws.com/${path}`;
}

/**
 * The `s3(…)` table function for one object (csv-mapping's `UploadSource`).
 *
 * - Production: `s3(url, format[, structure], extra_credentials(role_arn = …))`;
 *   ClickHouse Cloud assumes the role, so no key reaches SQL.
 * - Local development: `s3(url, access_key_id, secret_access_key, format[, structure])`.
 *
 * Every argument is a string literal through `clickHouseString`.
 */
export function uploadSource(configuration: IngestS3Configuration, key: string): UploadSource {
  const url = clickHouseString(uploadObjectUrl(configuration, key));
  return ({ format, structure }) => {
    const shape = [clickHouseString(format), ...(structure ? [clickHouseString(structure)] : [])];
    if (configuration.credentials) {
      const { accessKeyId, secretAccessKey } = configuration.credentials;
      return `s3(${[url, clickHouseString(accessKeyId), clickHouseString(secretAccessKey), ...shape].join(", ")})`;
    }
    if (!configuration.roleArn) throw new Error("No way for ClickHouse to read the upload bucket.");
    return `s3(${[url, ...shape].join(", ")}, extra_credentials(role_arn = ${clickHouseString(configuration.roleArn)}))`;
  };
}
