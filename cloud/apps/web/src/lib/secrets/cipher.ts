import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

const ALGORITHM = "aes-256-gcm";
const IV_BYTES = 12;
const KEY_BYTES = 32;

export type EncryptedSecretPayload = {
  keyProvider: string;
  keyReference: string | null;
  encryptedDataKey: string | null;
  keyVersion: number | null;
  /**
   * The KMS encryption context shape the data key was generated under
   * (`@hypequery-app/execution-contract/kms`). Absent or null is the legacy
   * version 1; only `aws-kms` payloads carry it.
   */
  kmsContextVersion?: number | null;
  iv: string;
  ciphertext: string;
  authTag: string;
  /**
   * The exact context the secret was encrypted under, for payloads stored
   * inline next to the row they belong to. Informational for the cipher:
   * `encrypt` never sets it and `decrypt` never reads it; callers choose the
   * context (see `./bound-context`).
   */
  encryptionContext?: string;
};

export interface SecretCipher {
  encrypt(plaintext: string, context: string): Promise<EncryptedSecretPayload>;
  decrypt(payload: EncryptedSecretPayload, context: string): Promise<string>;
}

export const LOCAL_KEY_PROVIDER = "local-aes-gcm";

type KeyRing = ReadonlyMap<number, Buffer>;

function decodeKey(value: string, version: number) {
  const key = Buffer.from(value, "base64");
  if (key.length !== KEY_BYTES) {
    throw new Error(`Secret encryption key version ${version} must decode to ${KEY_BYTES} bytes.`);
  }
  return key;
}

export function createAesGcmSecretCipher(
  encodedKeys: Record<string, string>,
  currentVersion: number,
): SecretCipher {
  const keys: KeyRing = new Map(
    Object.entries(encodedKeys).map(([version, value]) => {
      const numericVersion = Number(version);
      if (!Number.isSafeInteger(numericVersion) || numericVersion < 1) {
        throw new Error(`Invalid secret encryption key version: ${version}.`);
      }
      return [numericVersion, decodeKey(value, numericVersion)];
    }),
  );
  const currentKey = keys.get(currentVersion);
  if (!currentKey) {
    throw new Error(`Secret encryption key version ${currentVersion} is not configured.`);
  }

  return {
    async encrypt(plaintext, context) {
      const iv = randomBytes(IV_BYTES);
      const cipher = createCipheriv(ALGORITHM, currentKey, iv);
      cipher.setAAD(Buffer.from(context, "utf8"));
      const ciphertext = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);

      return {
        keyProvider: LOCAL_KEY_PROVIDER,
        keyReference: null,
        encryptedDataKey: null,
        keyVersion: currentVersion,
        iv: iv.toString("base64"),
        ciphertext: ciphertext.toString("base64"),
        authTag: cipher.getAuthTag().toString("base64"),
      };
    },

    async decrypt(payload, context) {
      if (payload.keyProvider !== LOCAL_KEY_PROVIDER || payload.keyVersion === null) {
        throw new Error(`The ${payload.keyProvider} secret provider is not available locally.`);
      }
      const key = keys.get(payload.keyVersion);
      if (!key) {
        throw new Error(`Secret encryption key version ${payload.keyVersion} is not configured.`);
      }

      const decipher = createDecipheriv(ALGORITHM, key, Buffer.from(payload.iv, "base64"), {
        // A truncated tag would otherwise be accepted.
        authTagLength: 16,
      });
      decipher.setAAD(Buffer.from(context, "utf8"));
      decipher.setAuthTag(Buffer.from(payload.authTag, "base64"));

      return Buffer.concat([
        decipher.update(Buffer.from(payload.ciphertext, "base64")),
        decipher.final(),
      ]).toString("utf8");
    },
  };
}

export function localSecretCipherFromEnvironment(
  environment: Readonly<Record<string, string | undefined>> = process.env,
): SecretCipher {
  const serializedKeys = environment.CLICKHOUSE_CREDENTIAL_KEYS;
  const serializedVersion = environment.CLICKHOUSE_CREDENTIAL_CURRENT_KEY_VERSION;

  if (!serializedKeys || !serializedVersion) {
    throw new Error("ClickHouse credential encryption keys are not configured.");
  }

  let keys: unknown;
  try {
    keys = JSON.parse(serializedKeys);
  } catch {
    throw new Error("CLICKHOUSE_CREDENTIAL_KEYS must be valid JSON.");
  }

  if (
    typeof keys !== "object" ||
    keys === null ||
    Array.isArray(keys) ||
    !Object.values(keys).every((value) => typeof value === "string")
  ) {
    throw new Error("CLICKHOUSE_CREDENTIAL_KEYS must map key versions to base64 keys.");
  }

  const currentVersion = Number(serializedVersion);
  if (!Number.isSafeInteger(currentVersion) || currentVersion < 1) {
    throw new Error("CLICKHOUSE_CREDENTIAL_CURRENT_KEY_VERSION must be a positive integer.");
  }

  return createAesGcmSecretCipher(keys as Record<string, string>, currentVersion);
}
