import { describe, expect, it } from "vitest";
import { createCipheriv, randomBytes } from "node:crypto";
import { cloudKmsEncryptionContext } from "@hypequery-app/execution-contract/kms";
import { createAesGcmSecretCipher } from "../../web/src/lib/secrets/cipher.js";
import { createAwsKmsSecretCipher } from "../../web/src/lib/secrets/aws-kms-cipher.js";
import { createGcpKmsSecretCipher } from "../../web/src/lib/secrets/gcp-kms-cipher.js";
import type { GcpKmsClient } from "@hypequery-app/execution-contract/gcp-kms";
import { generateSealingKeyPair } from "@hypequery-app/execution-contract/local-sealing";
import {
  createLocalSealingCipher,
  parseWebSecretsKeys,
} from "../../web/src/lib/secrets/local-sealing-cipher.js";
import { sealingPublicKey } from "@hypequery-app/execution-contract/local-sealing";
import {
  createGcpKmsSecretDecryptor,
  createKmsSecretDecryptor,
  localSecretDecryptorFromEnvironment,
  parseClickHousePassword,
  secretDecryptorFromEnvironment,
} from "./secrets.js";

describe("the app ClickHouse credential compatibility", () => {
  it("decrypts the actual the app local secret format and extracts its password", async () => {
    const encodedKey = Buffer.alloc(32, 7).toString("base64");
    const writer = createAesGcmSecretCipher({ "1": encodedKey }, 1);
    const reader = localSecretDecryptorFromEnvironment({
      CLICKHOUSE_CREDENTIAL_KEYS: JSON.stringify({ "1": encodedKey }),
    });
    const context = "clickhouse-credentials:org-1:env-1";
    const encrypted = await writer.encrypt(
      JSON.stringify({ password: "correct-password" }),
      context,
    );

    expect(parseClickHousePassword(await reader.decrypt(encrypted, context))).toBe(
      "correct-password",
    );
    await expect(reader.decrypt(encrypted, "clickhouse-credentials:org-2:env-1")).rejects.toThrow();
  });

  it("refuses a bare string or malformed credential JSON", () => {
    expect(() => parseClickHousePassword("decrypted-password")).toThrow();
    expect(() => parseClickHousePassword('{"password":0}')).toThrow();
  });

  it("uses local keys in development even when AWS_REGION is set", async () => {
    const encodedKey = Buffer.alloc(32, 7).toString("base64");
    const writer = createAesGcmSecretCipher({ "1": encodedKey }, 1);
    const context = "clickhouse-credentials:org-1:env-1";
    const encrypted = await writer.encrypt(JSON.stringify({ password: "local" }), context);
    const reader = secretDecryptorFromEnvironment({
      NODE_ENV: "development",
      AWS_REGION: "eu-west-1",
      CLICKHOUSE_CREDENTIAL_KEYS: JSON.stringify({ "1": encodedKey }),
    });
    expect(parseClickHousePassword(await reader.decrypt(encrypted, context))).toBe("local");
  });

  it("names the missing KMS key id in production instead of falling back to local keys", () => {
    expect(() =>
      secretDecryptorFromEnvironment({
        NODE_ENV: "production",
        AWS_REGION: "eu-west-1",
        CLICKHOUSE_CREDENTIAL_KEYS: JSON.stringify({ "1": Buffer.alloc(32, 7).toString("base64") }),
      }),
    ).toThrow(
      "GCP_KMS_CREDENTIALS_KEY, CLICKHOUSE_KMS_KEY_ID or HYPEQUERY_SEALING_PRIVATE_KEYS is required in production.",
    );
  });

  it("selects the KMS decryptor whenever the key id is set", () => {
    const reader = secretDecryptorFromEnvironment({
      NODE_ENV: "production",
      AWS_REGION: "eu-west-1",
      CLICKHOUSE_KMS_KEY_ID: "arn:aws:kms:eu-west-1:123456789012:key/k",
    });
    expect(typeof reader.decrypt).toBe("function");
    expect(() =>
      secretDecryptorFromEnvironment({
        NODE_ENV: "production",
        CLICKHOUSE_KMS_KEY_ID: "arn:aws:kms:eu-west-1:123456789012:key/k",
      }),
    ).toThrow("AWS_REGION is required.");
  });

  /**
   * KMS as it really behaves: a data key decrypts only under the exact
   * encryption context it was generated with. Without this, a mismatch between
   * how the app writes and how the executor reads stays invisible until the
   * first production query.
   */
  function strictKms() {
    const issued = new Map<string, { key: Buffer; context: string }>();
    return {
      async send(command: { input: Record<string, unknown> }) {
        const input = command.input;
        const context = JSON.stringify(input.EncryptionContext ?? {});
        if ("KeySpec" in input) {
          const key = randomBytes(32);
          const blob = randomBytes(16);
          issued.set(blob.toString("hex"), { key, context });
          return {
            Plaintext: new Uint8Array(key),
            CiphertextBlob: new Uint8Array(blob),
            KeyId: "arn:aws:kms:eu-central-1:1:key/abc",
          };
        }
        const record = issued.get(Buffer.from(input.CiphertextBlob as Uint8Array).toString("hex"));
        if (!record || record.context !== context) {
          throw Object.assign(new Error("InvalidCiphertextException"), {
            name: "InvalidCiphertextException",
          });
        }
        return { Plaintext: new Uint8Array(record.key) };
      },
    };
  }

  it("decrypts what the app encrypted with AWS KMS", async () => {
    const kms = strictKms();
    const writer = createAwsKmsSecretCipher(kms as never, "alias/hypequery-cloud");
    const reader = createKmsSecretDecryptor(kms as never);
    const context = "clickhouse-credentials:org-1:env-1";
    const encrypted = await writer.encrypt(JSON.stringify({ password: "kms-password" }), context);

    expect(parseClickHousePassword(await reader.decrypt(encrypted, context))).toBe("kms-password");
    await expect(reader.decrypt(encrypted, "clickhouse-credentials:org-2:env-1")).rejects.toThrow();
    // The stored version picks the context: a version 2 key is not a legacy key.
    await expect(
      reader.decrypt({ ...encrypted, kmsContextVersion: null }, context),
    ).rejects.toThrow("InvalidCiphertextException");
  });

  // A truncated GCM tag lowers the forgery bar unless the decipher pins its length.
  it("refuses a truncated authentication tag on the local and AWS paths", async () => {
    const truncated = (tag: string) => Buffer.from(tag, "base64").subarray(0, 4).toString("base64");
    const context = "clickhouse-credentials:org-1:env-1";
    const kms = strictKms();
    const kmsSecret = await createAwsKmsSecretCipher(kms as never, "alias/hypequery-cloud").encrypt(
      JSON.stringify({ password: "kms-password" }),
      context,
    );
    await expect(
      createKmsSecretDecryptor(kms as never).decrypt(
        { ...kmsSecret, authTag: truncated(kmsSecret.authTag) },
        context,
      ),
    ).rejects.toThrow();

    const encodedKey = Buffer.alloc(32, 7).toString("base64");
    const localSecret = await createAesGcmSecretCipher({ "1": encodedKey }, 1).encrypt(
      JSON.stringify({ password: "local-password" }),
      context,
    );
    const local = localSecretDecryptorFromEnvironment({
      CLICKHOUSE_CREDENTIAL_KEYS: JSON.stringify({ "1": encodedKey }),
    });
    await expect(
      local.decrypt({ ...localSecret, authTag: truncated(localSecret.authTag) }, context),
    ).rejects.toThrow();
  });

  it("still decrypts a legacy data key, generated under the version 1 context", async () => {
    const kms = strictKms();
    const context = "clickhouse-credentials:org-1:env-1";
    const issued = (await kms.send({
      input: { KeySpec: "AES_256", EncryptionContext: cloudKmsEncryptionContext(context, 1) },
    })) as { Plaintext: Uint8Array; CiphertextBlob: Uint8Array; KeyId: string };
    const iv = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", issued.Plaintext, iv);
    cipher.setAAD(Buffer.from(context, "utf8"));
    const ciphertext = Buffer.concat([cipher.update('{"password":"old"}', "utf8"), cipher.final()]);
    const legacy = {
      keyProvider: "aws-kms",
      keyReference: issued.KeyId,
      encryptedDataKey: Buffer.from(issued.CiphertextBlob).toString("base64"),
      keyVersion: null,
      iv: iv.toString("base64"),
      ciphertext: ciphertext.toString("base64"),
      authTag: cipher.getAuthTag().toString("base64"),
    };
    const reader = createKmsSecretDecryptor(kms as never);

    // Rows written before the column existed read it as null.
    expect(parseClickHousePassword(await reader.decrypt(legacy, context))).toBe("old");
    expect(
      parseClickHousePassword(
        await reader.decrypt({ ...legacy, kmsContextVersion: null }, context),
      ),
    ).toBe("old");
    await expect(reader.decrypt({ ...legacy, kmsContextVersion: 2 }, context)).rejects.toThrow(
      "InvalidCiphertextException",
    );
  });
});

describe("Google Cloud KMS (decision 0027)", () => {
  const ring = "projects/hypequery-prod/locations/europe-west3/keyRings/hypequery/cryptoKeys";
  const keys = {
    credentialsKey: `${ring}/clickhouse-credentials`,
    webSecretsKey: `${ring}/web-secrets`,
  };

  /** One Cloud KMS both sides talk to, binding the additional data like the real one. */
  function sharedKms(): GcpKmsClient {
    const material = new Map<string, Buffer>();
    const keyFor = (name: string) => {
      if (!material.has(name)) material.set(name, randomBytes(32));
      return material.get(name)!;
    };
    return {
      async encrypt(keyName, plaintext, aad) {
        const iv = randomBytes(12);
        const cipher = createCipheriv("aes-256-gcm", keyFor(keyName), iv);
        cipher.setAAD(aad);
        const body = Buffer.concat([cipher.update(plaintext), cipher.final()]);
        return {
          keyVersionName: `${keyName}/cryptoKeyVersions/1`,
          ciphertext: Buffer.concat([iv, cipher.getAuthTag(), body]),
        };
      },
      async decrypt(keyName, ciphertext, aad) {
        const { createDecipheriv } = await import("node:crypto");
        const blob = Buffer.from(ciphertext);
        const decipher = createDecipheriv("aes-256-gcm", keyFor(keyName), blob.subarray(0, 12));
        decipher.setAAD(aad);
        decipher.setAuthTag(blob.subarray(12, 28));
        return Buffer.concat([decipher.update(blob.subarray(28)), decipher.final()]);
      },
    };
  }

  it("opens exactly what the app's Google cipher wrote", async () => {
    const kms = sharedKms();
    const context = "clickhouse-credentials:org-1:project-1";
    const sealed = await createGcpKmsSecretCipher(kms, keys).encrypt('{"password":"pw"}', context);
    const reader = createGcpKmsSecretDecryptor(kms, keys.credentialsKey);
    await expect(reader.decrypt(sealed, context)).resolves.toBe('{"password":"pw"}');
    await expect(
      reader.decrypt(sealed, "clickhouse-credentials:org-2:project-1"),
    ).rejects.toThrow();
  });

  it("refuses a web secret: it reads ClickHouse credentials only", async () => {
    const kms = sharedKms();
    const sealed = await createGcpKmsSecretCipher(kms, keys).encrypt(
      "refresh-token",
      "tenant-mcp-upstream-refresh:grant-1",
    );
    await expect(
      createGcpKmsSecretDecryptor(kms, keys.credentialsKey).decrypt(
        sealed,
        "tenant-mcp-upstream-refresh:grant-1",
      ),
    ).rejects.toThrow("unexpected Cloud KMS key");
  });

  it("selects the Google decryptor and refuses both providers at once", () => {
    expect(
      typeof secretDecryptorFromEnvironment({
        NODE_ENV: "production",
        GCP_KMS_CREDENTIALS_KEY: keys.credentialsKey,
      }).decrypt,
    ).toBe("function");
    expect(() =>
      secretDecryptorFromEnvironment({
        NODE_ENV: "production",
        GCP_KMS_CREDENTIALS_KEY: keys.credentialsKey,
        CLICKHOUSE_KMS_KEY_ID: "arn:aws:kms:eu-west-1:123456789012:key/k",
      }),
    ).toThrow("Configure one of");
    expect(() =>
      secretDecryptorFromEnvironment({ NODE_ENV: "production", GCP_KMS_CREDENTIALS_KEY: "k" }),
    ).toThrow("GCP_KMS_CREDENTIALS_KEY must be");
  });
});

describe("local sealing (decision 0034 §6)", () => {
  const pair = generateSealingKeyPair();
  const context = "clickhouse-credentials:org-1:project-1";
  const writer = createLocalSealingCipher(
    sealingPublicKey(pair.publicKey, "PUBLIC"),
    parseWebSecretsKeys(`1:${randomBytes(32).toString("base64")}`),
  );

  it("opens in production what the app sealed, and only the web tier can't", async () => {
    const sealed = await writer.encrypt(JSON.stringify({ password: "correct-password" }), context);
    const reader = secretDecryptorFromEnvironment({
      NODE_ENV: "production",
      HYPEQUERY_SEALING_PRIVATE_KEYS: pair.privateKey,
    });
    expect(parseClickHousePassword(await reader.decrypt(sealed, context))).toBe("correct-password");
    await expect(writer.decrypt(sealed, context)).rejects.toThrow();
    await expect(
      reader.decrypt(sealed, "clickhouse-credentials:org-2:project-1"),
    ).rejects.toThrow();
  });

  it("refuses a secret sealed to another key pair, or written by another store", async () => {
    const reader = secretDecryptorFromEnvironment({
      NODE_ENV: "production",
      HYPEQUERY_SEALING_PRIVATE_KEYS: generateSealingKeyPair().privateKey,
    });
    const sealed = await writer.encrypt(JSON.stringify({ password: "p" }), context);
    await expect(reader.decrypt(sealed, context)).rejects.toThrow(
      "Stored secret was sealed to a key this executor doesn't hold.",
    );
    const local = await createAesGcmSecretCipher(
      { "1": Buffer.alloc(32, 7).toString("base64") },
      1,
    ).encrypt("p", context);
    await expect(reader.decrypt(local, context)).rejects.toThrow("is not local sealing");
  });

  it("refuses sealing keys beside a KMS, and malformed keys at startup", () => {
    expect(() =>
      secretDecryptorFromEnvironment({
        HYPEQUERY_SEALING_PRIVATE_KEYS: pair.privateKey,
        CLICKHOUSE_KMS_KEY_ID: "arn:aws:kms:eu-west-1:123456789012:key/k",
      }),
    ).toThrow("Configure one of");
    expect(() =>
      secretDecryptorFromEnvironment({ HYPEQUERY_SEALING_PRIVATE_KEYS: pair.publicKey }),
    ).toThrow("HYPEQUERY_SEALING_PRIVATE_KEYS must hold X25519 private keys");
  });
});
