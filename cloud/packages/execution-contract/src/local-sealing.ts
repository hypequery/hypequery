/// <reference types="node" />
// Server-only: exported as `@hypequery-app/execution-contract/local-sealing`.
//
// Credential sealing without a KMS (decision 0034 §6). A self-hosted instance
// keeps decision 0021 (only the executor reads ClickHouse credentials) with a
// key pair instead of two KMS keys: the web tier holds an X25519 public key
// and can only seal; the executor holds the private key and opens.
//
// The envelope has the shape of the KMS ones. The secret is encrypted with a
// random data key (AES-256-GCM, the context string as additional data). The
// data key is wrapped for the recipient: an ephemeral X25519 key agrees a
// shared secret with the recipient's public key, HKDF-SHA256 turns it into a
// wrapping key bound to both public keys, and AES-256-GCM wraps the data key
// with the version 2 context map as additional data, as the Google envelope
// does. A wrapped key moved to another organisation, project or purpose fails
// to unwrap.
//
// The app seals and the executor opens with these same functions, for the reason
// `./kms` gives.
import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createPrivateKey,
  createPublicKey,
  diffieHellman,
  generateKeyPairSync,
  hkdfSync,
  randomBytes,
  type KeyObject,
} from "node:crypto";
import { cloudKmsAdditionalData } from "./gcp-kms.js";

export const LOCAL_SEALING_PROVIDER = "local-x25519";

const ALGORITHM = "aes-256-gcm";
const DATA_KEY_BYTES = 32;
const IV_BYTES = 12;
const AUTH_TAG_BYTES = 16;
const PUBLIC_KEY_BYTES = 32;
const WRAPPED_BYTES = PUBLIC_KEY_BYTES + IV_BYTES + DATA_KEY_BYTES + AUTH_TAG_BYTES;
const WRAP_INFO = Buffer.from("hypequery:local-sealing:v1", "utf8");
const MAX_PRIVATE_KEYS = 8;

/** The stored envelope fields this module reads and writes. */
export interface LocalSealingEnvelope {
  readonly keyProvider: string;
  readonly keyReference: string | null;
  readonly encryptedDataKey: string | null;
  readonly keyVersion: number | null;
  readonly kmsContextVersion?: number | null;
  readonly iv: string;
  readonly ciphertext: string;
  readonly authTag: string;
}

export type SealingPublicKey = {
  readonly key: KeyObject;
  /** Names the key pair in stored envelopes (`keyReference`), so rotation can keep old pairs. */
  readonly fingerprint: string;
};

/** The executor's private keys by the fingerprint of their public half. */
export type SealingPrivateKeys = ReadonlyMap<string, KeyObject>;

/** The raw 32-byte public key: the tail of its SPKI encoding. */
function rawPublicKey(key: KeyObject): Buffer {
  const spki = key.export({ format: "der", type: "spki" });
  return Buffer.from(spki.subarray(spki.length - PUBLIC_KEY_BYTES));
}

function publicKeyFromRaw(raw: Buffer): KeyObject {
  // SPKI for X25519 (RFC 8410): a fixed 12-byte header and the key.
  const header = Buffer.from("302a300506032b656e032100", "hex");
  return createPublicKey({ key: Buffer.concat([header, raw]), format: "der", type: "spki" });
}

function fingerprintOf(publicKey: KeyObject): string {
  return createHash("sha256").update(rawPublicKey(publicKey)).digest("base64url").slice(0, 22);
}

function decodeKey(value: string, variable: string): Buffer {
  const trimmed = value.trim();
  if (!trimmed || !/^[A-Za-z0-9+/]+={0,2}$/.test(trimmed)) {
    throw new Error(`${variable} must be base64 (DER) X25519 key material.`);
  }
  return Buffer.from(trimmed, "base64");
}

/**
 * The web tier's sealing key: an X25519 public key, SPKI DER in base64, as
 * `openssl pkey -pubout -outform DER | base64` prints it.
 */
export function sealingPublicKey(value: string | undefined, variable: string): SealingPublicKey {
  if (!value?.trim()) throw new Error(`${variable} is required.`);
  let key: KeyObject;
  try {
    key = createPublicKey({ key: decodeKey(value, variable), format: "der", type: "spki" });
  } catch {
    throw new Error(`${variable} must be an X25519 public key (SPKI DER, base64).`);
  }
  if (key.asymmetricKeyType !== "x25519") {
    throw new Error(`${variable} must be an X25519 public key (SPKI DER, base64).`);
  }
  return { key, fingerprint: fingerprintOf(key) };
}

/**
 * The executor's opening keys: X25519 private keys, PKCS#8 DER in base64, as
 * `openssl genpkey -algorithm X25519 -outform DER | base64` prints them.
 * Comma-separated, so a rotated-out key can stay until every secret sealed to
 * it has been saved again.
 */
export function sealingPrivateKeys(
  value: string | undefined,
  variable: string,
): SealingPrivateKeys {
  const entries = (value ?? "")
    .split(",")
    .map((entry) => entry.trim())
    .filter(Boolean);
  if (entries.length === 0) throw new Error(`${variable} is required.`);
  if (entries.length > MAX_PRIVATE_KEYS) {
    throw new Error(`${variable} holds at most ${MAX_PRIVATE_KEYS} keys.`);
  }
  const keys = new Map<string, KeyObject>();
  for (const entry of entries) {
    let key: KeyObject;
    try {
      key = createPrivateKey({ key: decodeKey(entry, variable), format: "der", type: "pkcs8" });
    } catch {
      throw new Error(`${variable} must hold X25519 private keys (PKCS#8 DER, base64).`);
    }
    if (key.asymmetricKeyType !== "x25519") {
      throw new Error(`${variable} must hold X25519 private keys (PKCS#8 DER, base64).`);
    }
    keys.set(fingerprintOf(createPublicKey(key)), key);
  }
  return keys;
}

/** Whether a value looks like a private key, so a web tier handed one by mistake can refuse it. */
export function isSealingPrivateKey(value: string | undefined): boolean {
  try {
    sealingPrivateKeys(value, "value");
    return true;
  } catch {
    return false;
  }
}

/** A new key pair in the encodings the two environment variables take. */
export function generateSealingKeyPair(): {
  readonly publicKey: string;
  readonly privateKey: string;
  readonly fingerprint: string;
} {
  const pair = generateKeyPairSync("x25519");
  return {
    publicKey: pair.publicKey.export({ format: "der", type: "spki" }).toString("base64"),
    privateKey: pair.privateKey.export({ format: "der", type: "pkcs8" }).toString("base64"),
    fingerprint: fingerprintOf(pair.publicKey),
  };
}

function wrappingKey(shared: Buffer, ephemeral: Buffer, recipient: Buffer): Buffer {
  // X25519 with a low-order point gives all zeros: an attacker-chosen
  // ephemeral key must not produce a wrapping key anyone can derive.
  if (shared.every((byte) => byte === 0)) throw new Error("Sealed secret has an invalid key.");
  return Buffer.from(
    hkdfSync("sha256", shared, Buffer.concat([ephemeral, recipient]), WRAP_INFO, DATA_KEY_BYTES),
  );
}

/** Seal a secret so that only a holder of the recipient's private key can open it. */
export function sealWithPublicKey(
  recipient: SealingPublicKey,
  plaintext: string,
  context: string,
): LocalSealingEnvelope & { kmsContextVersion: 2 } {
  const additionalData = cloudKmsAdditionalData(context);
  const dataKey = randomBytes(DATA_KEY_BYTES);
  const ephemeral = generateKeyPairSync("x25519");
  const ephemeralPublic = rawPublicKey(ephemeral.publicKey);
  const shared = diffieHellman({ privateKey: ephemeral.privateKey, publicKey: recipient.key });
  const kek = wrappingKey(shared, ephemeralPublic, rawPublicKey(recipient.key));
  try {
    const wrapIv = randomBytes(IV_BYTES);
    const wrap = createCipheriv(ALGORITHM, kek, wrapIv);
    wrap.setAAD(additionalData);
    const wrapped = Buffer.concat([wrap.update(dataKey), wrap.final()]);

    const iv = randomBytes(IV_BYTES);
    const cipher = createCipheriv(ALGORITHM, dataKey, iv);
    cipher.setAAD(Buffer.from(context, "utf8"));
    const ciphertext = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
    return {
      keyProvider: LOCAL_SEALING_PROVIDER,
      keyReference: recipient.fingerprint,
      encryptedDataKey: Buffer.concat([
        ephemeralPublic,
        wrapIv,
        wrapped,
        wrap.getAuthTag(),
      ]).toString("base64"),
      keyVersion: null,
      kmsContextVersion: 2,
      iv: iv.toString("base64"),
      ciphertext: ciphertext.toString("base64"),
      authTag: cipher.getAuthTag().toString("base64"),
    };
  } finally {
    dataKey.fill(0);
    kek.fill(0);
    shared.fill(0);
  }
}

/**
 * Open an envelope sealed by `sealWithPublicKey`. The envelope names its key
 * pair; one this reader doesn't hold is refused.
 */
export function openWithPrivateKey(
  keys: SealingPrivateKeys,
  envelope: LocalSealingEnvelope,
  context: string,
): string {
  if (
    envelope.keyProvider !== LOCAL_SEALING_PROVIDER ||
    !envelope.keyReference ||
    !envelope.encryptedDataKey
  ) {
    throw new Error(`The ${envelope.keyProvider} secret provider is not local sealing.`);
  }
  if (envelope.kmsContextVersion !== 2) {
    throw new Error("Sealed secrets must use context version 2.");
  }
  const privateKey = keys.get(envelope.keyReference);
  if (!privateKey) throw new Error("Stored secret was sealed to a key this executor doesn't hold.");
  const blob = Buffer.from(envelope.encryptedDataKey, "base64");
  if (blob.length !== WRAPPED_BYTES) throw new Error("Sealed secret has an invalid key.");
  const ephemeralPublic = blob.subarray(0, PUBLIC_KEY_BYTES);
  const wrapIv = blob.subarray(PUBLIC_KEY_BYTES, PUBLIC_KEY_BYTES + IV_BYTES);
  const wrapped = blob.subarray(PUBLIC_KEY_BYTES + IV_BYTES, WRAPPED_BYTES - AUTH_TAG_BYTES);
  const wrapTag = blob.subarray(WRAPPED_BYTES - AUTH_TAG_BYTES);

  let shared: Buffer;
  try {
    shared = diffieHellman({
      privateKey,
      publicKey: publicKeyFromRaw(Buffer.from(ephemeralPublic)),
    });
  } catch {
    throw new Error("Sealed secret has an invalid key.");
  }
  const kek = wrappingKey(
    shared,
    Buffer.from(ephemeralPublic),
    rawPublicKey(createPublicKey(privateKey)),
  );
  let dataKey: Buffer | undefined;
  try {
    const unwrap = createDecipheriv(ALGORITHM, kek, wrapIv);
    unwrap.setAAD(cloudKmsAdditionalData(context));
    unwrap.setAuthTag(wrapTag);
    dataKey = Buffer.concat([unwrap.update(wrapped), unwrap.final()]);

    const decipher = createDecipheriv(ALGORITHM, dataKey, Buffer.from(envelope.iv, "base64"));
    decipher.setAAD(Buffer.from(context, "utf8"));
    decipher.setAuthTag(Buffer.from(envelope.authTag, "base64"));
    return Buffer.concat([
      decipher.update(Buffer.from(envelope.ciphertext, "base64")),
      decipher.final(),
    ]).toString("utf8");
  } finally {
    dataKey?.fill(0);
    kek.fill(0);
    shared.fill(0);
  }
}
