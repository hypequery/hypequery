/**
 * Uploaded files load into a per-project database named `up_<32 hex>`. That
 * name means nothing to the person who uploaded them, so the UI says "your
 * data" instead. Pure, so client components can use it.
 */
export const UPLOAD_DATABASE_PATTERN = /^up_[0-9a-f]{32}$/;

export function isUploadDatabase(name: string): boolean {
  return UPLOAD_DATABASE_PATTERN.test(name);
}
