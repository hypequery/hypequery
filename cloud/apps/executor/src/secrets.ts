import { createDecipheriv } from "node:crypto";
import { DecryptCommand, KMSClient } from "@aws-sdk/client-kms";
import {
  cloudKmsEncryptionContext,
  kmsContextVersionOf,
} from "@hypequery-app/execution-contract/kms";
import {
  createGcpKmsRestClient,
  gcpCryptoKeyName,
  metadataServerAccessToken,
  openWithGcpKms,
  type GcpKmsClient,
} from "@hypequery-app/execution-contract/gcp-kms";
import {
  openWithPrivateKey,
  sealingPrivateKeys,
  type SealingPrivateKeys,
} from "@hypequery-app/execution-contract/local-sealing";

const ALGORITHM = "aes-256-gcm";
const AWS_KMS_PROVIDER = "aws-kms";

export interface EncryptedSecret {
  readonly keyProvider: string;
  readonly keyReference: string | null;
  readonly encryptedDataKey: string | null;
  readonly keyVersion: number | null;
  /** KMS encryption context shape; null or absent is the legacy version 1. */
  readonly kmsContextVersion?: number | null;
  readonly iv: string;
  readonly ciphertext: string;
  readonly authTag: string;
}

/**
 * Decrypt only.
 *
 * The app's cipher can encrypt and decrypt because it writes credentials. The
 * executor only ever reads them, and saying so in the interface is what lets
 * its KMS grant be `kms:Decrypt` alone — no `GenerateDataKey`, no
 * `kms:Encrypt`. A worker that cannot mint a data key cannot be turned into a
 * tool for writing new secrets, whatever else goes wrong in it.
 */
export interface SecretDecryptor {
  decrypt(secret: EncryptedSecret, context: string): Promise<string>;
}

/** The app stores a JSON credential object, not a bare password. */
export function parseClickHousePassword(plaintext: string): string {
  let value: unknown;
  try {
    value = JSON.parse(plaintext);
  } catch {
    throw new Error("Stored ClickHouse credentials are invalid.");
  }
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error("Stored ClickHouse credentials are invalid.");
  }
  const password = (value as Record<string, unknown>).password;
  if (typeof password !== "string" || password.length > 1_024) {
    throw new Error("Stored ClickHouse credentials are invalid.");
  }
  return password;
}

/**
 * The app's KMS encryption context, from the shared contract package. This was a
 * local `{ purpose: context }` that did not match what the app writes, so every
 * production decrypt failed.
 */
const encryptionContext = cloudKmsEncryptionContext;

export function createKmsSecretDecryptor(client: {
  send(command: DecryptCommand): Promise<{ Plaintext?: Uint8Array }>;
}): SecretDecryptor {
  return {
    async decrypt(secret, context) {
      if (
        secret.keyProvider !== AWS_KMS_PROVIDER ||
        !secret.keyReference ||
        !secret.encryptedDataKey
      ) {
        throw new Error(`The ${secret.keyProvider} secret provider is not AWS KMS.`);
      }

      const result = await client.send(
        new DecryptCommand({
          CiphertextBlob: Buffer.from(secret.encryptedDataKey, "base64"),
          EncryptionContext: encryptionContext(
            context,
            kmsContextVersionOf(secret.kmsContextVersion),
          ),
          // Naming the key makes KMS refuse a blob encrypted under a different
          // one, rather than decrypting whatever it was handed.
          KeyId: secret.keyReference,
          EncryptionAlgorithm: "SYMMETRIC_DEFAULT",
        }),
      );

      if (!result.Plaintext) {
        throw new Error("AWS KMS Decrypt did not return a data key.");
      }

      const key = Buffer.from(result.Plaintext);
      try {
        const decipher = createDecipheriv(ALGORITHM, key, Buffer.from(secret.iv, "base64"), {
          // A truncated tag would otherwise be accepted.
          authTagLength: 16,
        });
        decipher.setAAD(Buffer.from(context, "utf8"));
        decipher.setAuthTag(Buffer.from(secret.authTag, "base64"));
        return Buffer.concat([
          decipher.update(Buffer.from(secret.ciphertext, "base64")),
          decipher.final(),
        ]).toString("utf8");
      } finally {
        // Zeroed rather than left for the collector: this buffer is the only
        // plaintext key material the process ever holds.
        key.fill(0);
        result.Plaintext.fill(0);
      }
    },
  };
}

export function kmsSecretDecryptorFromEnvironment(environment: NodeJS.ProcessEnv): SecretDecryptor {
  const region = environment.AWS_REGION?.trim();
  if (!region) throw new Error("AWS_REGION is required.");
  return createKmsSecretDecryptor(new KMSClient({ region }) as never);
}

function localKeyRing(environment: NodeJS.ProcessEnv): Map<number, Buffer> {
  if (environment.NODE_ENV === "production") {
    throw new Error("Local ClickHouse keys cannot be used by the production executor.");
  }
  let encodedKeys: unknown;
  try {
    encodedKeys = JSON.parse(environment.CLICKHOUSE_CREDENTIAL_KEYS ?? "");
  } catch {
    throw new Error("CLICKHOUSE_CREDENTIAL_KEYS must be valid JSON.");
  }
  if (typeof encodedKeys !== "object" || encodedKeys === null || Array.isArray(encodedKeys)) {
    throw new Error("CLICKHOUSE_CREDENTIAL_KEYS must map key versions to base64 keys.");
  }
  const keys = new Map<number, Buffer>();
  for (const [version, encoded] of Object.entries(encodedKeys)) {
    const numericVersion = Number(version);
    if (
      !Number.isSafeInteger(numericVersion) ||
      numericVersion < 1 ||
      typeof encoded !== "string"
    ) {
      throw new Error("CLICKHOUSE_CREDENTIAL_KEYS contains an invalid key version.");
    }
    const key = Buffer.from(encoded, "base64");
    if (key.length !== 32) throw new Error("ClickHouse credential keys must be 32 bytes.");
    keys.set(numericVersion, key);
  }
  if (keys.size === 0) throw new Error("CLICKHOUSE_CREDENTIAL_KEYS must not be empty.");
  return keys;
}

/** Mirrors the app's local AES-GCM reader for the two-process development setup. */
export function localSecretDecryptorFromEnvironment(
  environment: NodeJS.ProcessEnv,
): SecretDecryptor {
  const keys = localKeyRing(environment);
  return {
    async decrypt(secret, context) {
      if (secret.keyProvider !== "local-aes-gcm" || secret.keyVersion === null) {
        throw new Error("Stored ClickHouse secret is not encrypted with a local key.");
      }
      const key = keys.get(secret.keyVersion);
      if (!key) throw new Error("Stored ClickHouse secret uses an unavailable key version.");
      const decipher = createDecipheriv(ALGORITHM, key, Buffer.from(secret.iv, "base64"), {
        // A truncated tag would otherwise be accepted.
        authTagLength: 16,
      });
      decipher.setAAD(Buffer.from(context, "utf8"));
      decipher.setAuthTag(Buffer.from(secret.authTag, "base64"));
      return Buffer.concat([
        decipher.update(Buffer.from(secret.ciphertext, "base64")),
        decipher.final(),
      ]).toString("utf8");
    },
  };
}

/**
 * Google Cloud KMS (decision 0027). The Cloud Run service account holds
 * `cryptoKeyDecrypter` on the credentials key alone, and a row naming any other
 * key is refused before Cloud KMS is called.
 */
export function createGcpKmsSecretDecryptor(
  client: GcpKmsClient,
  credentialsKey: string,
): SecretDecryptor {
  return {
    decrypt: (secret, context) => openWithGcpKms(client, credentialsKey, secret, context),
  };
}

export function gcpKmsSecretDecryptorFromEnvironment(
  environment: NodeJS.ProcessEnv,
): SecretDecryptor {
  const credentialsKey = gcpCryptoKeyName(
    environment.GCP_KMS_CREDENTIALS_KEY,
    "GCP_KMS_CREDENTIALS_KEY",
  );
  return createGcpKmsSecretDecryptor(
    createGcpKmsRestClient(metadataServerAccessToken()),
    credentialsKey,
  );
}

/**
 * Local sealing (decision 0034 §6): a self-hosted instance without a KMS. The
 * web tier seals to the public half of a key this process alone holds.
 */
export const SEALING_PRIVATE_KEYS = "HYPEQUERY_SEALING_PRIVATE_KEYS";

export function createLocalSealingDecryptor(keys: SealingPrivateKeys): SecretDecryptor {
  return {
    decrypt: async (secret, context) => openWithPrivateKey(keys, secret, context),
  };
}

export function localSealingDecryptorFromEnvironment(
  environment: NodeJS.ProcessEnv,
): SecretDecryptor {
  return createLocalSealingDecryptor(
    sealingPrivateKeys(environment[SEALING_PRIVATE_KEYS], SEALING_PRIVATE_KEYS),
  );
}

/** Which secret store the environment selects; more than one is a configuration error. */
export function secretStoreOf(
  environment: NodeJS.ProcessEnv,
): "gcp-kms" | "aws-kms" | "local-sealing" | null {
  const selected = [
    environment.GCP_KMS_CREDENTIALS_KEY?.trim() ? ("gcp-kms" as const) : null,
    environment.CLICKHOUSE_KMS_KEY_ID?.trim() ? ("aws-kms" as const) : null,
    environment[SEALING_PRIVATE_KEYS]?.trim() ? ("local-sealing" as const) : null,
  ].filter((store) => store !== null);
  if (selected.length > 1) {
    throw new Error(
      `Configure one of GCP_KMS_CREDENTIALS_KEY, CLICKHOUSE_KMS_KEY_ID or ${SEALING_PRIVATE_KEYS}.`,
    );
  }
  return selected[0] ?? null;
}

export function secretDecryptorFromEnvironment(environment: NodeJS.ProcessEnv): SecretDecryptor {
  const store = secretStoreOf(environment);
  if (store === "gcp-kms") return gcpKmsSecretDecryptorFromEnvironment(environment);
  if (store === "aws-kms") return kmsSecretDecryptorFromEnvironment(environment);
  if (store === "local-sealing") return localSealingDecryptorFromEnvironment(environment);
  // Named explicitly rather than left to the local reader's refusal, so the
  // startup log says which variable the task definition is missing.
  if (environment.NODE_ENV === "production") {
    throw new Error(
      `GCP_KMS_CREDENTIALS_KEY, CLICKHOUSE_KMS_KEY_ID or ${SEALING_PRIVATE_KEYS} is required in production.`,
    );
  }
  return localSecretDecryptorFromEnvironment(environment);
}
