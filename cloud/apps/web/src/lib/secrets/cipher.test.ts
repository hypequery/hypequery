import { randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";

import { createAesGcmSecretCipher, localSecretCipherFromEnvironment } from "./cipher";

function encodedKey() {
  return randomBytes(32).toString("base64");
}

describe("AES-GCM secret cipher", () => {
  it("round-trips a secret without exposing its plaintext", async () => {
    const cipher = createAesGcmSecretCipher({ "1": encodedKey() }, 1);
    const plaintext = JSON.stringify({
      username: "analytics_ro",
      password: "not-in-the-database",
    });

    const encrypted = await cipher.encrypt(plaintext, "org:env");

    expect(encrypted.keyVersion).toBe(1);
    expect(encrypted.keyProvider).toBe("local-aes-gcm");
    expect(encrypted.ciphertext).not.toContain("analytics_ro");
    expect(encrypted.ciphertext).not.toContain("not-in-the-database");
    await expect(cipher.decrypt(encrypted, "org:env")).resolves.toBe(plaintext);
  });

  it("rejects tampering and the wrong encryption context", async () => {
    const cipher = createAesGcmSecretCipher({ "1": encodedKey() }, 1);
    const encrypted = await cipher.encrypt("secret", "org:env");

    await expect(cipher.decrypt(encrypted, "another-org:env")).rejects.toThrow();
    await expect(
      cipher.decrypt(
        { ...encrypted, ciphertext: `${encrypted.ciphertext.slice(0, -2)}AA` },
        "org:env",
      ),
    ).rejects.toThrow();
  });

  // Security assessment 2026-12: GCM verifies only as many tag bytes as it is
  // given, so a truncated tag lowers the forgery bar unless its length is pinned.
  it("refuses a truncated authentication tag", async () => {
    const cipher = createAesGcmSecretCipher({ "1": encodedKey() }, 1);
    const encrypted = await cipher.encrypt("secret", "org:env");
    const truncated = Buffer.from(encrypted.authTag, "base64").subarray(0, 4).toString("base64");

    await expect(cipher.decrypt({ ...encrypted, authTag: truncated }, "org:env")).rejects.toThrow();
  });

  it("keeps old key versions available for rotation", async () => {
    const firstKey = encodedKey();
    const oldCipher = createAesGcmSecretCipher({ "1": firstKey }, 1);
    const encrypted = await oldCipher.encrypt("secret", "org:env");
    const rotatedCipher = createAesGcmSecretCipher({ "1": firstKey, "2": encodedKey() }, 2);

    await expect(rotatedCipher.decrypt(encrypted, "org:env")).resolves.toBe("secret");
    expect((await rotatedCipher.encrypt("new", "org:env")).keyVersion).toBe(2);
  });

  it("validates environment configuration", () => {
    expect(() => localSecretCipherFromEnvironment({})).toThrow(
      "ClickHouse credential encryption keys are not configured.",
    );
    expect(() =>
      localSecretCipherFromEnvironment({
        CLICKHOUSE_CREDENTIAL_KEYS: JSON.stringify({ "1": encodedKey() }),
        CLICKHOUSE_CREDENTIAL_CURRENT_KEY_VERSION: "1",
      }),
    ).not.toThrow();
  });
});
