import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import type { GcpKmsClient } from "@hypequery-app/execution-contract/gcp-kms";

import { createGcpKmsSecretCipher, gcpKmsKeysFromEnvironment } from "./gcp-kms-cipher";

const RING = "projects/hypequery-prod/locations/europe-west3/keyRings/hypequery/cryptoKeys";
const keys = {
  credentialsKey: `${RING}/clickhouse-credentials`,
  webSecretsKey: `${RING}/web-secrets`,
};

/** A fake Cloud KMS that, like the real IAM grants, lets this runtime decrypt only web secrets. */
function webRuntimeKms(): GcpKmsClient & { calls: string[] } {
  const material = new Map<string, Buffer>();
  const keyFor = (name: string) => {
    if (!material.has(name)) material.set(name, randomBytes(32));
    return material.get(name)!;
  };
  const calls: string[] = [];
  return {
    calls,
    async encrypt(keyName, plaintext, aad) {
      calls.push(`encrypt ${keyName}`);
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
      calls.push(`decrypt ${keyName}`);
      if (keyName !== keys.webSecretsKey) {
        throw new Error("Cloud KMS decrypt failed (HTTP 403 PERMISSION_DENIED).");
      }
      const blob = Buffer.from(ciphertext);
      const decipher = createDecipheriv("aes-256-gcm", keyFor(keyName), blob.subarray(0, 12));
      decipher.setAAD(aad);
      decipher.setAuthTag(blob.subarray(12, 28));
      return Buffer.concat([decipher.update(blob.subarray(28)), decipher.final()]);
    },
  };
}

describe("Google Cloud KMS secret cipher", () => {
  it("wraps ClickHouse credentials under the credentials key, which it cannot decrypt", async () => {
    const kms = webRuntimeKms();
    const cipher = createGcpKmsSecretCipher(kms, keys);
    const context = "clickhouse-credentials:org-1:project-1";

    const sealed = await cipher.encrypt('{"password":"pw"}', context);
    expect(sealed.keyReference).toBe(keys.credentialsKey);
    await expect(cipher.decrypt(sealed, context)).rejects.toThrow("PERMISSION_DENIED");
  });

  it("round-trips its own secrets under the web secrets key", async () => {
    const kms = webRuntimeKms();
    const cipher = createGcpKmsSecretCipher(kms, keys);
    for (const context of [
      "embed-oidc-client-secret:client-1",
      "tenant-mcp-upstream-refresh:grant-1",
    ]) {
      const sealed = await cipher.encrypt("value", context);
      expect(sealed.keyReference).toBe(keys.webSecretsKey);
      await expect(cipher.decrypt(sealed, context)).resolves.toBe("value");
    }
  });

  it("refuses a credentials row relabelled with a web-secrets context before calling KMS", async () => {
    const kms = webRuntimeKms();
    const cipher = createGcpKmsSecretCipher(kms, keys);
    const sealed = await cipher.encrypt("pw", "clickhouse-credentials:org-1:project-1");
    kms.calls.length = 0;
    await expect(
      cipher.decrypt(sealed, "embed-oidc-client-secret:org-1:project-1"),
    ).rejects.toThrow("unexpected Cloud KMS key");
    expect(kms.calls).toEqual([]);
  });

  it("reads both keys from the environment", () => {
    expect(
      gcpKmsKeysFromEnvironment({
        GCP_KMS_CREDENTIALS_KEY: keys.credentialsKey,
        GCP_KMS_WEB_SECRETS_KEY: keys.webSecretsKey,
      }),
    ).toEqual(keys);
    expect(() =>
      gcpKmsKeysFromEnvironment({ GCP_KMS_CREDENTIALS_KEY: keys.credentialsKey }),
    ).toThrow("GCP_KMS_WEB_SECRETS_KEY");
  });
});
