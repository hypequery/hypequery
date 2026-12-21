import { gcsObjects, iamBlobSigner, signedGcsReadUrl } from "@hypequery-app/execution-contract/gcs";
import { metadataServerAccessToken } from "@hypequery-app/execution-contract/gcp-kms";
import { clickHouseString, type UploadSource } from "@hypequery/onboard-engine/csv-mapping";
import type { IngestGcsConfiguration, IngestStorage } from "./configuration.js";
import { createUploadObjects, uploadSource, type UploadObjects } from "./s3.js";

export interface UploadStorage {
  readonly objects: UploadObjects;
  readonly source: (objectKey: string) => UploadSource | Promise<UploadSource>;
  /** Settings the store admin sends with every statement. */
  readonly adminSettings: Readonly<Record<string, string>>;
}

/**
 * A signed GET URL fails a HEAD request (the method is signed), so ClickHouse
 * mustn't make one before reading. A read-only user can't change settings, so
 * only the ingest worker's admin sends this.
 */
const NO_HEAD_REQUEST = Object.freeze({ http_make_head_request: "0" });

/**
 * The `url(…)` table function for one object on Google Cloud: a V4 signed GET
 * URL, so ClickHouse holds no Google credential and the signature expires
 * after `signedUrlSeconds`. The store admin sends `NO_HEAD_REQUEST`.
 */
export function gcsUploadSource(signedUrl: string): UploadSource {
  const url = clickHouseString(signedUrl);
  return ({ format, structure }) =>
    `url(${[url, clickHouseString(format), ...(structure ? [clickHouseString(structure)] : [])].join(", ")})`;
}

function gcsStorage(configuration: IngestGcsConfiguration): UploadStorage {
  const accessToken = metadataServerAccessToken();
  const signer = iamBlobSigner({ accessToken });
  return {
    objects: gcsObjects({ bucket: configuration.bucket, accessToken }),
    adminSettings: NO_HEAD_REQUEST,
    async source(key) {
      return gcsUploadSource(
        await signedGcsReadUrl(signer, {
          bucket: configuration.bucket,
          key,
          expiresInSeconds: configuration.signedUrlSeconds,
        }),
      );
    },
  };
}

/** S3 (AWS, MinIO locally) or Google Cloud Storage, by configuration. */
export function uploadStorage(storage: IngestStorage): UploadStorage {
  if (storage.provider === "gcs") return gcsStorage(storage);
  return {
    objects: createUploadObjects(storage),
    source: (key) => uploadSource(storage, key),
    adminSettings: {},
  };
}
