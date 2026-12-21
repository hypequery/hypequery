/// <reference types="node" />
// Server-only: exported as `@hypequery-app/execution-contract/kms`, never
// from the package root, so the envelope types stay free of Node APIs.
import { createHash } from "node:crypto";

/**
 * Which shape of KMS encryption context a stored data key was generated under.
 *
 * - `1` (stored as null): `{ Application, ContextHash }`. The purpose and the
 *   organisation and owner are only inside the hash, so IAM cannot tell a
 *   ClickHouse credential from an OIDC client secret, and CloudTrail cannot say
 *   whose secret a `Decrypt` opened.
 * - `2`: `{ Application, Purpose, Scope }` in clear. Key policies condition on
 *   `Purpose` (the web role decrypts only its own purposes, the executor only
 *   ClickHouse credentials), and CloudTrail records the scope of every
 *   `Decrypt`, which is what bounds the blast radius after a compromise.
 *
 * Every new data key is generated under `CURRENT_KMS_CONTEXT_VERSION`. Version 1
 * keys are re-wrapped with `kms:ReEncrypt` (`apps/web/scripts/rewrap-kms-context.mjs`),
 * which never exposes the data key, and the AES-GCM layer is unchanged because
 * its AAD is the context string itself, not this map.
 */
export type CloudKmsContextVersion = 1 | 2;

export const CURRENT_KMS_CONTEXT_VERSION: CloudKmsContextVersion = 2;

/** The stored column value: null is the legacy version 1. */
export function kmsContextVersionOf(stored: number | null | undefined): CloudKmsContextVersion {
  if (stored == null || stored === 1) return 1;
  if (stored === 2) return 2;
  throw new Error("Unknown KMS context version.");
}

/**
 * The purpose prefix of an app secret context string: everything before the
 * first `:`, e.g. `clickhouse-credentials` for
 * `clickhouse-credentials:<organisation>:<project>`.
 */
export function kmsPurposeOf(context: string): string {
  const separator = context.indexOf(":");
  const purpose = separator === -1 ? "" : context.slice(0, separator);
  if (!/^[a-z][a-z0-9-]{0,63}$/.test(purpose) || separator === context.length - 1) {
    throw new Error("Secret context has no purpose prefix.");
  }
  return purpose;
}

/**
 * The AWS KMS encryption context for an app secret.
 *
 * KMS decrypts a data key only under the exact context it was generated with,
 * so the writer (the app) and every reader (the executor) must build it
 * identically. Sharing this one function is what keeps them in step. A copy
 * drifted once, and every production decrypt failed while local development,
 * which does not use KMS, kept working.
 */
export function cloudKmsEncryptionContext(
  context: string,
  /** Required: a reader that guessed would fail every legacy or every new secret. */
  version: CloudKmsContextVersion,
): Record<string, string> {
  if (version === 1) {
    return {
      Application: "hypequery-cloud",
      ContextHash: createHash("sha256").update(context).digest("hex"),
    };
  }
  const purpose = kmsPurposeOf(context);
  return {
    Application: "hypequery-cloud",
    Purpose: purpose,
    // Opaque app ids only (organisation, project or legacy environment); never
    // customer data.
    Scope: context.slice(purpose.length + 1),
  };
}
