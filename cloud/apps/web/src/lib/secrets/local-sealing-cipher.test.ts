import { randomBytes } from "node:crypto";
import {
  generateSealingKeyPair,
  openWithPrivateKey,
  sealingPrivateKeys,
  sealingPublicKey,
} from "@hypequery-app/execution-contract/local-sealing";
import { describe, expect, it } from "vitest";

import {
  createLocalSealingCipher,
  localSealingCipherFromEnvironment,
  localSealingProblems,
  parseWebSecretsKeys,
} from "./local-sealing-cipher";

const key = () => randomBytes(32).toString("base64");
const CLICKHOUSE = "clickhouse-credentials:org-1:project-1";
const OIDC = "embed-oidc-client-secret:org-1:client-1";

describe("local sealing cipher (decision 0034 §6)", () => {
  const pair = generateSealingKeyPair();
  const webKeys = `1:${key()}`;
  const cipher = createLocalSealingCipher(
    sealingPublicKey(pair.publicKey, "PUBLIC"),
    parseWebSecretsKeys(webKeys),
  );

  it("seals a ClickHouse credential that only the executor's key opens", async () => {
    const sealed = await cipher.encrypt('{"password":"p"}', CLICKHOUSE);
    expect(sealed).toMatchObject({ keyProvider: "local-x25519", keyReference: pair.fingerprint });
    await expect(cipher.decrypt(sealed, CLICKHOUSE)).rejects.toThrow(
      "ClickHouse credentials are read only by the execution service.",
    );
    expect(
      openWithPrivateKey(sealingPrivateKeys(pair.privateKey, "PRIVATE"), sealed, CLICKHOUSE),
    ).toBe('{"password":"p"}');
  });

  it("reads and writes the web tier's own secrets with its own key", async () => {
    const stored = await cipher.encrypt("client-secret", OIDC);
    expect(stored).toMatchObject({ keyProvider: "local-aes-gcm", keyVersion: 1 });
    await expect(cipher.decrypt(stored, OIDC)).resolves.toBe("client-secret");
    // A ClickHouse credential re-labelled as the web tier's own still doesn't open.
    const sealed = await cipher.encrypt("p", CLICKHOUSE);
    await expect(cipher.decrypt(sealed, OIDC)).rejects.toThrow();
  });

  it("writes with the highest key version and still reads older ones", async () => {
    const first = `1:${key()}`;
    const before = createLocalSealingCipher(
      sealingPublicKey(pair.publicKey, "PUBLIC"),
      parseWebSecretsKeys(first),
    );
    const old = await before.encrypt("s", OIDC);
    const after = createLocalSealingCipher(
      sealingPublicKey(pair.publicKey, "PUBLIC"),
      parseWebSecretsKeys(`${first}, 2:${key()}`),
    );
    expect((await after.encrypt("s", OIDC)).keyVersion).toBe(2);
    await expect(after.decrypt(old, OIDC)).resolves.toBe("s");
  });

  it("refuses malformed web secrets keys", () => {
    for (const value of [
      "",
      key(),
      "0:" + key(),
      `1:${key()},1:${key()}`,
      "1:short",
      "a:" + key(),
    ]) {
      expect(() => parseWebSecretsKeys(value)).toThrow(/HYPEQUERY_WEB_SECRETS_KEYS/);
    }
  });

  it("names what is wrong with the configuration", () => {
    const good = {
      HYPEQUERY_SEALING_PUBLIC_KEY: pair.publicKey,
      HYPEQUERY_WEB_SECRETS_KEYS: webKeys,
    };
    expect(localSealingProblems({})).toEqual([]);
    expect(localSealingProblems(good)).toEqual([]);
    expect(localSealingProblems({ HYPEQUERY_SEALING_PUBLIC_KEY: pair.publicKey })).toEqual([
      "HYPEQUERY_SEALING_PUBLIC_KEY and HYPEQUERY_WEB_SECRETS_KEYS must be configured together.",
    ]);
    expect(
      localSealingProblems({ ...good, HYPEQUERY_SEALING_PUBLIC_KEY: pair.privateKey }),
    ).toEqual(["HYPEQUERY_SEALING_PUBLIC_KEY holds a private key. It takes the public half."]);
    expect(
      localSealingProblems({ ...good, HYPEQUERY_SEALING_PRIVATE_KEYS: pair.privateKey })[0],
    ).toMatch(/belongs to the executor only/);
    expect(() =>
      localSealingCipherFromEnvironment({
        ...good,
        HYPEQUERY_SEALING_PRIVATE_KEYS: pair.privateKey,
      }),
    ).toThrow(/belongs to the executor only/);
  });
});
