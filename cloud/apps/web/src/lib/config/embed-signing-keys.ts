type Environment = Readonly<Record<string, string | undefined>>;

/** HS256 needs a key at least as long as its output; every key is exactly this. */
export const EMBED_SIGNING_KEY_BYTES = 32;

const KEY_ID = /^[A-Za-z0-9._-]{1,64}$/;

/**
 * The keys embed tokens are signed and verified with.
 *
 * Only the gateway verifies these tokens, so a symmetric key is enough. Every
 * listed key verifies; only `currentKeyId` signs. Rotation adds the new key,
 * moves `currentKeyId` to it, and removes the old key once every token it
 * signed has expired (15 minutes at most).
 */
export type EmbedSigningKeys = {
  readonly currentKeyId: string;
  readonly keys: ReadonlyMap<string, Uint8Array>;
};

/**
 * Reads `EMBED_TOKEN_SIGNING_KEYS` (JSON: key id → base64 32-byte key) and
 * `EMBED_TOKEN_CURRENT_KEY_ID`. Neither set: embedding is not configured and
 * `null` is returned. Problems are appended to `errors`.
 */
export function parseEmbedSigningKeys(
  environment: Environment,
  errors: string[],
): EmbedSigningKeys | null {
  const rawKeys = environment.EMBED_TOKEN_SIGNING_KEYS?.trim();
  const currentKeyId = environment.EMBED_TOKEN_CURRENT_KEY_ID?.trim();
  if (!rawKeys && !currentKeyId) return null;
  if (!rawKeys || !currentKeyId) {
    errors.push(
      "EMBED_TOKEN_SIGNING_KEYS and EMBED_TOKEN_CURRENT_KEY_ID must be configured together.",
    );
    return null;
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawKeys);
  } catch {
    errors.push("EMBED_TOKEN_SIGNING_KEYS must be valid JSON.");
    return null;
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    errors.push("EMBED_TOKEN_SIGNING_KEYS must map key ids to base64-encoded 32-byte keys.");
    return null;
  }

  const keys = new Map<string, Uint8Array>();
  for (const [keyId, encoded] of Object.entries(parsed)) {
    const key = typeof encoded === "string" ? Buffer.from(encoded, "base64") : null;
    if (!KEY_ID.test(keyId) || !key || key.byteLength !== EMBED_SIGNING_KEY_BYTES) {
      errors.push("EMBED_TOKEN_SIGNING_KEYS must map key ids to base64-encoded 32-byte keys.");
      return null;
    }
    keys.set(keyId, new Uint8Array(key));
  }
  if (!keys.has(currentKeyId)) {
    errors.push("EMBED_TOKEN_CURRENT_KEY_ID must name a key in EMBED_TOKEN_SIGNING_KEYS.");
    return null;
  }
  return { currentKeyId, keys };
}
