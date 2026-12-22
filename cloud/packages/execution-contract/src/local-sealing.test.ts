import { generateKeyPairSync } from "node:crypto";
import { describe, expect, it } from "vitest";

import {
  generateSealingKeyPair,
  isSealingPrivateKey,
  LOCAL_SEALING_PROVIDER,
  openWithPrivateKey,
  sealingPrivateKeys,
  sealingPublicKey,
  sealWithPublicKey,
} from "./local-sealing.js";

const CONTEXT = "clickhouse-credentials:org-1:project-1";
const SECRET = JSON.stringify({ password: "correct horse" });

function pair() {
  const generated = generateSealingKeyPair();
  return {
    ...generated,
    recipient: sealingPublicKey(generated.publicKey, "PUBLIC"),
    keys: sealingPrivateKeys(generated.privateKey, "PRIVATE"),
  };
}

describe("local sealing (decision 0034 §6)", () => {
  it("opens with the private key what the public key sealed", () => {
    const { recipient, keys, fingerprint } = pair();
    const envelope = sealWithPublicKey(recipient, SECRET, CONTEXT);
    expect(envelope).toMatchObject({
      keyProvider: LOCAL_SEALING_PROVIDER,
      keyReference: fingerprint,
      keyVersion: null,
      kmsContextVersion: 2,
    });
    expect(Buffer.from(envelope.encryptedDataKey!, "base64")).toHaveLength(92);
    expect(openWithPrivateKey(keys, envelope, CONTEXT)).toBe(SECRET);
  });

  it("never seals the same secret to the same bytes", () => {
    const { recipient } = pair();
    const first = sealWithPublicKey(recipient, SECRET, CONTEXT);
    const second = sealWithPublicKey(recipient, SECRET, CONTEXT);
    expect(first.ciphertext).not.toBe(second.ciphertext);
    expect(first.encryptedDataKey).not.toBe(second.encryptedDataKey);
  });

  it("refuses another organisation's, project's or purpose's context", () => {
    const { recipient, keys } = pair();
    const envelope = sealWithPublicKey(recipient, SECRET, CONTEXT);
    for (const context of [
      "clickhouse-credentials:org-2:project-1",
      "clickhouse-credentials:org-1:project-2",
      "embed-oidc-client-secret:org-1:project-1",
    ]) {
      expect(() => openWithPrivateKey(keys, envelope, context)).toThrow();
    }
  });

  it("refuses a tampered envelope", () => {
    const { recipient, keys } = pair();
    const envelope = sealWithPublicKey(recipient, SECRET, CONTEXT);
    const flip = (value: string) => {
      const bytes = Buffer.from(value, "base64");
      bytes[bytes.length - 1]! ^= 1;
      return bytes.toString("base64");
    };
    for (const tampered of [
      { ...envelope, ciphertext: flip(envelope.ciphertext) },
      { ...envelope, authTag: flip(envelope.authTag) },
      { ...envelope, encryptedDataKey: flip(envelope.encryptedDataKey!) },
      { ...envelope, encryptedDataKey: envelope.encryptedDataKey!.slice(4) },
      { ...envelope, kmsContextVersion: null },
      { ...envelope, keyProvider: "local-aes-gcm" },
    ]) {
      expect(() => openWithPrivateKey(keys, tampered, CONTEXT)).toThrow();
    }
  });

  it("refuses a low-order ephemeral key instead of deriving a guessable wrapping key", () => {
    const { recipient, keys } = pair();
    const envelope = sealWithPublicKey(recipient, SECRET, CONTEXT);
    const blob = Buffer.from(envelope.encryptedDataKey!, "base64");
    blob.fill(0, 0, 32);
    expect(() =>
      openWithPrivateKey(keys, { ...envelope, encryptedDataKey: blob.toString("base64") }, CONTEXT),
    ).toThrow("Sealed secret has an invalid key.");
  });

  it("keeps opening secrets sealed to a rotated-out key while it stays listed", () => {
    const old = pair();
    const current = pair();
    const sealedBefore = sealWithPublicKey(old.recipient, SECRET, CONTEXT);
    const sealedAfter = sealWithPublicKey(current.recipient, SECRET, CONTEXT);
    const both = sealingPrivateKeys(`${current.privateKey}, ${old.privateKey}`, "PRIVATE");
    expect(openWithPrivateKey(both, sealedBefore, CONTEXT)).toBe(SECRET);
    expect(openWithPrivateKey(both, sealedAfter, CONTEXT)).toBe(SECRET);
    expect(() => openWithPrivateKey(current.keys, sealedBefore, CONTEXT)).toThrow(
      "Stored secret was sealed to a key this executor doesn't hold.",
    );
  });

  it("refuses keys of the wrong kind, naming the variable", () => {
    const { publicKey, privateKey } = generateSealingKeyPair();
    const ed25519 = generateKeyPairSync("ed25519");
    expect(() => sealingPublicKey(undefined, "PUBLIC")).toThrow("PUBLIC is required.");
    expect(() => sealingPublicKey("not base64!", "PUBLIC")).toThrow(/PUBLIC must be/);
    expect(() => sealingPublicKey(privateKey, "PUBLIC")).toThrow(/PUBLIC must be an X25519 public/);
    expect(() =>
      sealingPublicKey(
        ed25519.publicKey.export({ format: "der", type: "spki" }).toString("base64"),
        "PUBLIC",
      ),
    ).toThrow(/X25519/);
    expect(() => sealingPrivateKeys("", "PRIVATE")).toThrow("PRIVATE is required.");
    expect(() => sealingPrivateKeys(publicKey, "PRIVATE")).toThrow(/PRIVATE must hold X25519/);
    expect(() => sealingPrivateKeys(Array(9).fill(privateKey).join(","), "PRIVATE")).toThrow(
      /at most 8/,
    );
    expect(isSealingPrivateKey(privateKey)).toBe(true);
    expect(isSealingPrivateKey(publicKey)).toBe(false);
  });
});
