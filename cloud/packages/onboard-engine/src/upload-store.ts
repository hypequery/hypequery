import { createHash, randomBytes } from "node:crypto";

import { SAFE_IDENTIFIER } from "./introspection";

/**
 * Decision 0023: names and credentials shared by the web tier and the ingest
 * worker for a project on the hosted upload store.
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * The project's database, and its reader's name: `up_` and the project UUID
 * as 32 lowercase hex digits. Removing the hyphens is the only change.
 */
export function uploadDatabaseName(projectId: string) {
  if (!UUID.test(projectId)) throw new Error("An upload project ID must be a UUID.");
  const name = `up_${projectId.replace(/-/g, "").toLowerCase()}`;
  if (!SAFE_IDENTIFIER.test(name)) throw new Error(`Unsafe upload database name: ${name}`);
  return name;
}

/** A reader password: 32 random bytes, base64url. Only the executor ever decrypts it. */
export function newUploadReaderPassword() {
  return randomBytes(32).toString("base64url");
}

/**
 * What the worker passes to `CREATE USER … IDENTIFIED WITH sha256_hash BY
 * '<sha256>' SALT '<salt>'`: ClickHouse checks `SHA256(password || salt)`.
 */
export function uploadReaderPasswordHash(password: string, salt = randomBytes(16).toString("hex")) {
  const sha256 = createHash("sha256")
    .update(password + salt, "utf8")
    .digest("hex");
  return { sha256, salt };
}

const HEX = /^[0-9a-f]+$/;

/** The hash and salt are untrusted input to the worker: hex only, fixed lengths. */
export function isUploadReaderPasswordHash(value: { sha256: string; salt: string }) {
  return (
    value.sha256.length === 64 &&
    HEX.test(value.sha256) &&
    value.salt.length >= 16 &&
    value.salt.length <= 64 &&
    HEX.test(value.salt)
  );
}
