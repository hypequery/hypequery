import {
  DecryptCommand,
  GenerateDataKeyCommand,
  KMSClient,
  type KMSClientConfig,
  type DecryptCommandOutput,
  type GenerateDataKeyCommandOutput,
} from "@aws-sdk/client-kms";
import { awsCredentialsProvider } from "@vercel/oidc-aws-credentials-provider";
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import {
  CURRENT_KMS_CONTEXT_VERSION,
  cloudKmsEncryptionContext,
  kmsContextVersionOf,
} from "@hypequery-app/execution-contract/kms";

import type { SecretCipher } from "./cipher";

const ALGORITHM = "aes-256-gcm";
const AWS_KMS_PROVIDER = "aws-kms";
const DATA_KEY_BYTES = 32;
const IV_BYTES = 12;

export interface KmsClient {
  send(
    command: GenerateDataKeyCommand | DecryptCommand,
  ): Promise<GenerateDataKeyCommandOutput | DecryptCommandOutput>;
}

export function kmsClientConfigFromEnvironment(
  environment: Readonly<Record<string, string | undefined>>,
  createCredentialsProvider: typeof awsCredentialsProvider = awsCredentialsProvider,
): KMSClientConfig {
  const keyId = environment.CLICKHOUSE_KMS_KEY_ID;
  const region = environment.AWS_REGION;
  if (!keyId || !region) {
    throw new Error("AWS_REGION and CLICKHOUSE_KMS_KEY_ID are required for AWS KMS encryption.");
  }

  const roleArn = environment.AWS_ROLE_ARN?.trim();

  return {
    region,
    maxAttempts: 3,
    ...(roleArn
      ? {
          credentials: createCredentialsProvider({ roleArn }),
        }
      : {}),
  };
}

/** Shared with the executor, which must decrypt under the identical context. */
const encryptionContext = cloudKmsEncryptionContext;

function requireDataKey(value: Uint8Array | undefined, operation: string) {
  if (!value || value.byteLength !== DATA_KEY_BYTES) {
    value?.fill(0);
    throw new Error(`AWS KMS ${operation} did not return an AES-256 data key.`);
  }
  return value;
}

export function createAwsKmsSecretCipher(client: KmsClient, keyId: string): SecretCipher {
  if (!keyId.trim()) {
    throw new Error("CLICKHOUSE_KMS_KEY_ID must not be empty.");
  }

  return {
    async encrypt(plaintext, context) {
      const result = (await client.send(
        new GenerateDataKeyCommand({
          KeyId: keyId,
          KeySpec: "AES_256",
          EncryptionContext: encryptionContext(context, CURRENT_KMS_CONTEXT_VERSION),
        }),
      )) as GenerateDataKeyCommandOutput;
      const plaintextDataKey = requireDataKey(result.Plaintext, "GenerateDataKey");
      if (!result.CiphertextBlob || !result.KeyId) {
        plaintextDataKey.fill(0);
        throw new Error("AWS KMS GenerateDataKey did not return an encrypted data key.");
      }

      const key = Buffer.from(plaintextDataKey);
      try {
        const iv = randomBytes(IV_BYTES);
        const cipher = createCipheriv(ALGORITHM, key, iv);
        cipher.setAAD(Buffer.from(context, "utf8"));
        const ciphertext = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);

        return {
          keyProvider: AWS_KMS_PROVIDER,
          keyReference: result.KeyId,
          encryptedDataKey: Buffer.from(result.CiphertextBlob).toString("base64"),
          keyVersion: null,
          kmsContextVersion: CURRENT_KMS_CONTEXT_VERSION,
          iv: iv.toString("base64"),
          ciphertext: ciphertext.toString("base64"),
          authTag: cipher.getAuthTag().toString("base64"),
        };
      } finally {
        key.fill(0);
        plaintextDataKey.fill(0);
      }
    },

    async decrypt(payload, context) {
      if (
        payload.keyProvider !== AWS_KMS_PROVIDER ||
        !payload.keyReference ||
        !payload.encryptedDataKey
      ) {
        throw new Error(`The ${payload.keyProvider} secret provider is not AWS KMS.`);
      }

      const result = (await client.send(
        new DecryptCommand({
          CiphertextBlob: Buffer.from(payload.encryptedDataKey, "base64"),
          EncryptionContext: encryptionContext(
            context,
            kmsContextVersionOf(payload.kmsContextVersion),
          ),
          KeyId: payload.keyReference,
          EncryptionAlgorithm: "SYMMETRIC_DEFAULT",
        }),
      )) as DecryptCommandOutput;
      const plaintextDataKey = requireDataKey(result.Plaintext, "Decrypt");
      if (result.KeyId !== payload.keyReference) {
        plaintextDataKey.fill(0);
        throw new Error("AWS KMS decrypted the data key with an unexpected key.");
      }

      const key = Buffer.from(plaintextDataKey);
      try {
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
      } finally {
        key.fill(0);
        plaintextDataKey.fill(0);
      }
    },
  };
}

export function awsKmsSecretCipherFromEnvironment(
  environment: Readonly<Record<string, string | undefined>> = process.env,
) {
  const keyId = environment.CLICKHOUSE_KMS_KEY_ID;
  const clientConfig = kmsClientConfigFromEnvironment(environment);

  return createAwsKmsSecretCipher(new KMSClient(clientConfig) as KmsClient, keyId!);
}
