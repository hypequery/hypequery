import {
  DecryptCommand,
  GenerateDataKeyCommand,
  type DecryptCommandOutput,
  type GenerateDataKeyCommandOutput,
} from "@aws-sdk/client-kms";
import { randomBytes } from "node:crypto";
import { describe, expect, it, vi } from "vitest";

import {
  createAwsKmsSecretCipher,
  kmsClientConfigFromEnvironment,
  type KmsClient,
} from "./aws-kms-cipher";

const KEY_ARN = "arn:aws:kms:eu-west-1:123456789012:key/00000000-0000-4000-8000-000000000000";

class FakeKmsClient implements KmsClient {
  readonly encryptedDataKey = randomBytes(64);
  readonly commands: Array<GenerateDataKeyCommand | DecryptCommand> = [];
  lastPlaintext?: Uint8Array;

  async send(
    command: GenerateDataKeyCommand | DecryptCommand,
  ): Promise<GenerateDataKeyCommandOutput | DecryptCommandOutput> {
    this.commands.push(command);
    this.lastPlaintext = randomBytes(32);

    if (command instanceof GenerateDataKeyCommand) {
      return {
        Plaintext: this.lastPlaintext,
        CiphertextBlob: this.encryptedDataKey,
        KeyId: KEY_ARN,
        $metadata: {},
      };
    }

    return {
      Plaintext: this.lastPlaintext,
      KeyId: KEY_ARN,
      $metadata: {},
    };
  }
}

describe("AWS KMS envelope cipher", () => {
  it("uses Vercel OIDC credentials when an AWS role is configured", () => {
    const credentials = vi.fn();
    const createCredentialsProvider = vi.fn(() => credentials);

    const config = kmsClientConfigFromEnvironment(
      {
        AWS_REGION: "eu-west-1",
        AWS_ROLE_ARN: "arn:aws:iam::123456789012:role/hypequery-cloud-vercel-production",
        CLICKHOUSE_KMS_KEY_ID: KEY_ARN,
      },
      createCredentialsProvider,
    );

    expect(createCredentialsProvider).toHaveBeenCalledWith({
      roleArn: "arn:aws:iam::123456789012:role/hypequery-cloud-vercel-production",
    });
    expect(config.credentials).toBe(credentials);
  });

  it("keeps the AWS SDK credential chain when no Vercel role is configured", () => {
    const createCredentialsProvider = vi.fn();

    const config = kmsClientConfigFromEnvironment(
      {
        AWS_REGION: "eu-west-1",
        CLICKHOUSE_KMS_KEY_ID: KEY_ARN,
      },
      createCredentialsProvider,
    );

    expect(createCredentialsProvider).not.toHaveBeenCalled();
    expect(config.credentials).toBeUndefined();
  });

  it("stores only the encrypted data key and clears plaintext key bytes", async () => {
    const kms = new FakeKmsClient();
    const cipher = createAwsKmsSecretCipher(kms, "alias/hypequery-cloud");

    const encrypted = await cipher.encrypt("database-password", "org:env");

    expect(encrypted.keyProvider).toBe("aws-kms");
    expect(encrypted.keyReference).toBe(KEY_ARN);
    expect(encrypted.encryptedDataKey).toBe(kms.encryptedDataKey.toString("base64"));
    expect(encrypted.ciphertext).not.toContain("database-password");
    expect(Array.from(kms.lastPlaintext ?? [])).toEqual(Array.from(new Uint8Array(32)));

    const command = kms.commands[0];
    expect(command).toBeInstanceOf(GenerateDataKeyCommand);
    expect((command as GenerateDataKeyCommand).input).toMatchObject({
      KeyId: "alias/hypequery-cloud",
      KeySpec: "AES_256",
      EncryptionContext: {
        Application: "hypequery-cloud",
      },
    });
  });

  it("binds KMS and AES decryption to the same context", async () => {
    const dataKey = randomBytes(32);
    const encryptKms = new FakeKmsClient();
    encryptKms.lastPlaintext = dataKey;
    encryptKms.send = async function (command) {
      this.commands.push(command);
      this.lastPlaintext = Buffer.from(dataKey);
      return {
        Plaintext: this.lastPlaintext,
        CiphertextBlob: this.encryptedDataKey,
        KeyId: KEY_ARN,
        $metadata: {},
      };
    };
    const cipher = createAwsKmsSecretCipher(encryptKms, "alias/hypequery-cloud");
    const encrypted = await cipher.encrypt("secret", "org:env");

    const decryptKms = new FakeKmsClient();
    decryptKms.send = async function (command) {
      this.commands.push(command);
      this.lastPlaintext = Buffer.from(dataKey);
      return {
        Plaintext: this.lastPlaintext,
        KeyId: KEY_ARN,
        $metadata: {},
      };
    };
    const decryptCipher = createAwsKmsSecretCipher(decryptKms, "alias/hypequery-cloud");

    await expect(decryptCipher.decrypt(encrypted, "org:env")).resolves.toBe("secret");
    await expect(decryptCipher.decrypt(encrypted, "another-org:env")).rejects.toThrow();
    // A truncated GCM tag is refused: the decipher pins its length.
    const truncated = Buffer.from(encrypted.authTag, "base64").subarray(0, 4).toString("base64");
    await expect(
      decryptCipher.decrypt({ ...encrypted, authTag: truncated }, "org:env"),
    ).rejects.toThrow();

    const command = decryptKms.commands[0];
    expect(command).toBeInstanceOf(DecryptCommand);
    expect((command as DecryptCommand).input).toMatchObject({
      KeyId: KEY_ARN,
      EncryptionAlgorithm: "SYMMETRIC_DEFAULT",
      EncryptionContext: {
        Application: "hypequery-cloud",
      },
    });
  });
});
