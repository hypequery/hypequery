/**
 * Identifier shapes used across routes, operations and stores. No imports, so
 * client components can use them too. None has the `g` flag, so sharing one
 * RegExp instance carries no `lastIndex` state between callers.
 */

/** A SHA-256 digest in lowercase hex: release, bundle and schema identities, subject hashes. */
export const SHA256_HEX = /^[0-9a-f]{64}$/;

/** A customer's tenant id as callers send it (header, token claim, filter). */
export const TENANT_ID = /^[A-Za-z0-9._:-]{1,128}$/;

/** An answer's id, as the model's tool call or a turn record names it (`?trace=`). */
export const ANSWER_ID = /^[A-Za-z0-9_-]{1,128}$/;

/** A lowercase UUID as the app mints them (draft and request ids). */
export const LOWERCASE_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** A UUID in either case, for ids a caller may have typed or copied. */
export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
