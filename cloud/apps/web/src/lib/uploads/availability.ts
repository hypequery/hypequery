import { uploadConfiguration, type UploadLimits } from "./config";

/** What the upload screen needs from the server: where data is kept and the limits it checks. */
export type UploadAvailability = {
  /** The store's region as configured for display, e.g. "Frankfurt"; null when none is. */
  readonly region: string | null;
  readonly limits: UploadLimits;
};

/**
 * Uploads show only when the bucket is configured.
 * `UPLOAD_STORE_REGION_LABEL` names the store's region for the data note;
 * without it the note names none (the bucket's region isn't the store's).
 */
export async function uploadAvailability(
  environment: Readonly<Record<string, string | undefined>> = process.env,
): Promise<UploadAvailability | null> {
  const configuration = uploadConfiguration(environment);
  if (!configuration) return null;
  return {
    region: environment.UPLOAD_STORE_REGION_LABEL?.trim() || null,
    limits: configuration.limits,
  };
}
