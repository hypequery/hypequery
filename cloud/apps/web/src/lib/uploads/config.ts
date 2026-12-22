import { isGcsBucketName } from "@hypequery-app/execution-contract/gcs";

/**
 * Decision 0023: the web tier's side of hosted CSV uploads. It holds no store
 * credential: only the bucket it presigns POSTs for and the limits it checks.
 * Uploads are off unless `UPLOAD_S3_BUCKET` (AWS, or MinIO locally) or
 * `UPLOAD_GCS_BUCKET` (Google Cloud) is set.
 */

export type UploadLimits = {
  /** Per file. */
  readonly maxFileBytes: number;
  /** Per request. */
  readonly maxFilesPerUpload: number;
  /** Loaded or loading tables per project. */
  readonly maxTablesPerProject: number;
  /** Loaded or loading bytes per project (file sizes, as uploaded). */
  readonly maxProjectBytes: number;
  /** Files started per organisation in the last 24 hours. */
  readonly dailyFilesPerOrganization: number;
  /** Bytes started per organisation in the last 24 hours. */
  readonly dailyBytesPerOrganization: number;
};

export const DEFAULT_UPLOAD_LIMITS: UploadLimits = Object.freeze({
  maxFileBytes: 100 * 1024 * 1024,
  maxFilesPerUpload: 10,
  maxTablesPerProject: 20,
  maxProjectBytes: 1024 * 1024 * 1024,
  dailyFilesPerOrganization: 50,
  dailyBytesPerOrganization: 2 * 1024 * 1024 * 1024,
});

type CommonConfiguration = {
  /** Seconds a presigned POST stays valid. */
  readonly postExpiresSeconds: number;
  readonly limits: UploadLimits;
};

/**
 * Google Cloud Storage: the web service account signs the POST policy with
 * IAM signBlob, so no key exists.
 */
export type GcsUploadConfiguration = CommonConfiguration & {
  readonly provider: "gcs";
  readonly bucket: string;
};

export type S3UploadConfiguration = CommonConfiguration & {
  readonly provider: "s3";
  readonly bucket: string;
  readonly region: string;
  /** Local development only (MinIO); production uses AWS's regional endpoint. */
  readonly endpoint?: string;
  /** Local development only; production signs with the web role (AWS_ROLE_ARN). */
  readonly credentials?: { readonly accessKeyId: string; readonly secretAccessKey: string };
};

export type UploadConfiguration = S3UploadConfiguration | GcsUploadConfiguration;

type Environment = Readonly<Record<string, string | undefined>>;

function positive(environment: Environment, name: string, fallback: number) {
  const raw = environment[name]?.trim();
  if (!raw) return fallback;
  const parsed = Number(raw);
  if (!Number.isSafeInteger(parsed) || parsed <= 0) throw new Error(`${name} is invalid.`);
  return parsed;
}

export function uploadConfiguration(
  environment: Environment = process.env,
): UploadConfiguration | null {
  const gcsBucket = environment.UPLOAD_GCS_BUCKET?.trim();
  const bucket = environment.UPLOAD_S3_BUCKET?.trim();
  if (gcsBucket) {
    if (bucket) throw new Error("Set UPLOAD_GCS_BUCKET or UPLOAD_S3_BUCKET, not both.");
    if (!isGcsBucketName(gcsBucket)) throw new Error("UPLOAD_GCS_BUCKET is invalid.");
    return Object.freeze({ provider: "gcs", bucket: gcsBucket, ...common(environment) });
  }
  if (!bucket) return null;
  const region = environment.UPLOAD_S3_REGION?.trim() || environment.AWS_REGION?.trim();
  if (!region) throw new Error("UPLOAD_S3_REGION is required when UPLOAD_S3_BUCKET is set.");
  const endpoint = environment.UPLOAD_S3_ENDPOINT?.trim();
  const accessKeyId = environment.UPLOAD_S3_ACCESS_KEY_ID?.trim();
  const secretAccessKey = environment.UPLOAD_S3_SECRET_ACCESS_KEY?.trim();
  const production = environment.NODE_ENV === "production";
  if (production && (endpoint || accessKeyId || secretAccessKey)) {
    throw new Error(
      "UPLOAD_S3_ENDPOINT and UPLOAD_S3_*_KEY are for local development only; production signs with the web role.",
    );
  }
  return Object.freeze({
    provider: "s3",
    bucket,
    region,
    ...(endpoint ? { endpoint } : {}),
    ...(accessKeyId && secretAccessKey ? { credentials: { accessKeyId, secretAccessKey } } : {}),
    ...common(environment),
  });
}

function common(environment: Environment): CommonConfiguration {
  const d = DEFAULT_UPLOAD_LIMITS;
  return {
    postExpiresSeconds: positive(environment, "UPLOAD_POST_EXPIRES_SECONDS", 600),
    limits: Object.freeze({
      maxFileBytes: positive(environment, "UPLOAD_MAX_FILE_BYTES", d.maxFileBytes),
      maxFilesPerUpload: positive(environment, "UPLOAD_MAX_FILES", d.maxFilesPerUpload),
      maxTablesPerProject: positive(environment, "UPLOAD_MAX_TABLES", d.maxTablesPerProject),
      maxProjectBytes: positive(environment, "UPLOAD_MAX_PROJECT_BYTES", d.maxProjectBytes),
      dailyFilesPerOrganization: positive(
        environment,
        "UPLOAD_DAILY_FILES",
        d.dailyFilesPerOrganization,
      ),
      dailyBytesPerOrganization: positive(
        environment,
        "UPLOAD_DAILY_BYTES",
        d.dailyBytesPerOrganization,
      ),
    }),
  };
}
