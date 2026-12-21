const CONTROL_CHARACTERS = /[\u0000-\u001f\u007f-\u009f]/;
const utf8 = new TextEncoder();

/** The longest project ID, in UTF-8 bytes. */
export const MAX_PROJECT_ID_BYTES = 256;

/**
 * Whether `value` can name an app database project. Project IDs are opaque
 * database keys (historical imports need not be UUIDs), so only the transport
 * shape is restricted: never trim, lowercase or infer an owner.
 *
 * Every envelope that targets a project checks it here, so an ID that works
 * through one contract cannot fail through another.
 */
export function isCloudProjectId(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    value.trim() === value &&
    utf8.encode(value).byteLength <= MAX_PROJECT_ID_BYTES &&
    !CONTROL_CHARACTERS.test(value)
  );
}
