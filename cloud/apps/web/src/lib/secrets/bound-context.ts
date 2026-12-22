import type { EncryptedSecretPayload, SecretCipher } from "./cipher";

/**
 * A kind of inline secret and the project it is bound to. The context is
 * `${prefix}${projectId}`; the prefix names the secret's purpose, so a payload
 * of one kind never decrypts as another.
 */
export type BoundSecretContext = {
  readonly prefix: string;
  readonly projectId: string;
};

/** A stored context names another owner, or another kind of secret, than the one being read. */
export class SecretContextMismatchError extends Error {
  constructor(prefix: string) {
    super(
      `The stored secret was not encrypted as this project's ${prefix.replace(/:$/, "")} secret.`,
    );
  }
}

/** Encrypts under the project's context and records that context in the payload. */
export async function encryptBoundSecret(
  cipher: SecretCipher,
  plaintext: string,
  { prefix, projectId }: BoundSecretContext,
): Promise<EncryptedSecretPayload> {
  const encryptionContext = `${prefix}${projectId}`;
  return { ...(await cipher.encrypt(plaintext, encryptionContext)), encryptionContext };
}

/**
 * Who may read an inline secret: its project, and the pre-track-X environment
 * that became that project (`legacy_environment_binding`), if any. Readers
 * load `legacyEnvironmentId` in the same query as the payload.
 */
export type BoundSecretOwner = BoundSecretContext & {
  readonly legacyEnvironmentId: string | null;
};

/**
 * Decrypts an inline secret, bound to its owner. A payload that records its
 * context decrypts only when that context is the project's own
 * (`${prefix}${projectId}`, every new payload) or, for a payload carried over
 * from before projects replaced environments, the context of the legacy
 * environment that became this project. A payload copied from another
 * project's row, or of another kind, is refused before the cipher is called.
 * A payload without a recorded context decrypts under the project's context.
 */
export function decryptBoundSecret(
  cipher: SecretCipher,
  payload: EncryptedSecretPayload,
  { prefix, projectId, legacyEnvironmentId }: BoundSecretOwner,
): Promise<string> {
  const own = `${prefix}${projectId}`;
  const stored = payload.encryptionContext;
  if (
    stored !== undefined &&
    stored !== own &&
    !(legacyEnvironmentId && stored === `${prefix}${legacyEnvironmentId}`)
  ) {
    return Promise.reject(new SecretContextMismatchError(prefix));
  }
  return cipher.decrypt(payload, stored ?? own);
}
