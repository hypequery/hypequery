/**
 * The Ed25519 public keys a licence may be signed with, as base64url (the `x`
 * of the JWK). `scripts/license-key.mjs keygen` makes a pair and prints the
 * line to add here; the private key never enters the repository.
 *
 * To rotate, add the new key first and keep the old one until every licence it
 * signed has expired. While this is empty no licence key is accepted.
 */
export const LICENSE_PUBLIC_KEYS: readonly string[] = [];
