import { randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";

import {
  generateSealingKeyPair,
  openWithPrivateKey,
  sealingPrivateKeys,
} from "@hypequery-app/execution-contract/local-sealing";

import { secretCipherForRuntime } from "./runtime-cipher";

describe("runtime secret cipher selection", () => {
  it("fails closed in production without a KMS", () => {
    expect(() => secretCipherForRuntime({ NODE_ENV: "production" })).toThrow(
      /need a KMS \(AWS or Google Cloud\) or, on a self-hosted instance, sealing keys/,
    );
  });

  it("allows the local cipher only outside production", () => {
    expect(() =>
      secretCipherForRuntime({
        NODE_ENV: "development",
        CLICKHOUSE_CREDENTIAL_KEYS: JSON.stringify({
          "1": randomBytes(32).toString("base64"),
        }),
        CLICKHOUSE_CREDENTIAL_CURRENT_KEY_VERSION: "1",
      }),
    ).not.toThrow();
  });

  it("seals in production when sealing keys are configured (decision 0034)", async () => {
    const { publicKey, privateKey } = generateSealingKeyPair();
    const environment = {
      NODE_ENV: "production",
      HYPEQUERY_SEALING_PUBLIC_KEY: publicKey,
      HYPEQUERY_WEB_SECRETS_KEYS: `1:${randomBytes(32).toString("base64")}`,
    };
    const cipher = secretCipherForRuntime(environment);
    const context = "clickhouse-credentials:org-1:project-1";
    const sealed = await cipher.encrypt("secret", context);
    expect(sealed.keyProvider).toBe("local-x25519");
    // Decision 0021: this runtime holds no key that opens it.
    await expect(cipher.decrypt(sealed, context)).rejects.toThrow(
      "ClickHouse credentials are read only by the execution service.",
    );
    expect(openWithPrivateKey(sealingPrivateKeys(privateKey, "PRIVATE"), sealed, context)).toBe(
      "secret",
    );
  });

  it("requires an AWS region when KMS is configured", () => {
    expect(() =>
      secretCipherForRuntime({
        NODE_ENV: "production",
        CLICKHOUSE_KMS_KEY_ID: "alias/hypequery-cloud",
      }),
    ).toThrow("AWS_REGION and CLICKHOUSE_KMS_KEY_ID are required for AWS KMS encryption.");
  });
});
