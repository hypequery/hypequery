/// <reference types="node" />
// Server-only: exported as `@hypequery-app/execution-contract/gcp-kms`.
//
// Google Cloud KMS envelope encryption (decision 0027, the Google fallback).
// The app seals and the executor opens with these same functions, for the reason
// `./kms` gives: a reader that builds the context differently fails every
// decrypt in production while local development, which uses no KMS, works.
//
// AWS KMS mints the data key; Cloud KMS has no GenerateDataKey, so the data key
// is 32 random bytes from Node and Cloud KMS wraps it with `encrypt`. The
// version 2 context map (`cloudKmsEncryptionContext`) is bound as the wrap's
// additional authenticated data, so a wrapped key moved to another
// organisation, project or purpose fails to unwrap, as it does on AWS.
//
// Cloud KMS IAM cannot condition on that data the way AWS key policies
// condition on `Purpose`. Decision 0021 (only the executor reads ClickHouse
// credentials) is kept by using two keys instead: ClickHouse credentials are
// wrapped under one key the web runtime may only encrypt with, and the app's
// own secrets under another it may encrypt and decrypt with.
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { cloudKmsEncryptionContext } from "./kms.js";

export const GCP_KMS_PROVIDER = "gcp-kms";

const ALGORITHM = "aes-256-gcm";
const DATA_KEY_BYTES = 32;
const IV_BYTES = 12;
const AUTH_TAG_BYTES = 16;
const KMS_ENDPOINT = "https://cloudkms.googleapis.com/v1";
const STS_ENDPOINT = "https://sts.googleapis.com/v1/token";
const METADATA_TOKEN_URL =
  "http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/token";
const CLOUD_PLATFORM_SCOPE = "https://www.googleapis.com/auth/cloud-platform";
const REQUEST_TIMEOUT_MS = 10_000;
const MAX_ATTEMPTS = 3;

const CRYPTO_KEY_NAME =
  /^projects\/[a-z][a-z0-9-]{4,28}[a-z0-9]\/locations\/[a-z0-9-]+\/keyRings\/[A-Za-z0-9_-]{1,63}\/cryptoKeys\/[A-Za-z0-9_-]{1,63}$/;
const WORKLOAD_IDENTITY_AUDIENCE =
  /^\/\/iam\.googleapis\.com\/projects\/[0-9]+\/locations\/global\/workloadIdentityPools\/[a-z0-9-]{4,32}\/providers\/[a-z0-9-]{4,32}$/;

type Fetch = typeof fetch;

/** The stored envelope fields this module reads and writes. */
export interface GcpKmsEnvelope {
  readonly keyProvider: string;
  readonly keyReference: string | null;
  readonly encryptedDataKey: string | null;
  readonly keyVersion: number | null;
  readonly kmsContextVersion?: number | null;
  readonly iv: string;
  readonly ciphertext: string;
  readonly authTag: string;
}

/**
 * A crypto key's full resource name, never a key version: Cloud KMS picks the
 * version from the ciphertext on decrypt, so storing the key keeps rotation
 * transparent.
 */
export function gcpCryptoKeyName(value: string | undefined, variable: string): string {
  const name = value?.trim() ?? "";
  if (!CRYPTO_KEY_NAME.test(name)) {
    throw new Error(
      `${variable} must be a Cloud KMS crypto key name (projects/…/locations/…/keyRings/…/cryptoKeys/…).`,
    );
  }
  return name;
}

export function isGcpCryptoKeyName(value: string | undefined): boolean {
  return CRYPTO_KEY_NAME.test(value?.trim() ?? "");
}

export function isWorkloadIdentityAudience(value: string | undefined): boolean {
  return WORKLOAD_IDENTITY_AUDIENCE.test(value?.trim() ?? "");
}

/**
 * The additional authenticated data for a data key wrap: the version 2 context
 * map as JSON with sorted keys, so every writer and reader produces the same
 * bytes.
 */
export function cloudKmsAdditionalData(context: string): Buffer {
  const map = cloudKmsEncryptionContext(context, 2);
  const sorted = Object.fromEntries(
    Object.entries(map).sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0)),
  );
  return Buffer.from(JSON.stringify(sorted), "utf8");
}

// --- access tokens -----------------------------------------------------------

export type AccessTokenSource = () => Promise<string>;

type IssuedToken = { readonly token: string; readonly expiresInSeconds: number };

/** Reuses a token until a minute before it expires; concurrent callers share one fetch. */
function cachedTokenSource(issue: () => Promise<IssuedToken>, now = Date.now): AccessTokenSource {
  let current: { token: string; refreshAt: number } | undefined;
  let pending: Promise<string> | undefined;
  return async () => {
    if (current && now() < current.refreshAt) return current.token;
    pending ??= issue()
      .then(({ token, expiresInSeconds }) => {
        current = { token, refreshAt: now() + Math.max(0, expiresInSeconds - 60) * 1_000 };
        return token;
      })
      .finally(() => {
        pending = undefined;
      });
    return pending;
  };
}

function issuedToken(body: unknown, source: string): IssuedToken {
  const record = (body ?? {}) as Record<string, unknown>;
  const token = record.access_token;
  const expiresIn = Number(record.expires_in ?? 0);
  if (typeof token !== "string" || !token) {
    throw new Error(`${source} did not return an access token.`);
  }
  return { token, expiresInSeconds: Number.isFinite(expiresIn) ? expiresIn : 0 };
}

/**
 * The attached service account's token from the metadata server: Cloud Run,
 * GKE and Compute Engine. No key file exists anywhere.
 */
export function metadataServerAccessToken(
  options: { fetch?: Fetch; now?: () => number } = {},
): AccessTokenSource {
  const fetchImpl = options.fetch ?? fetch;
  return cachedTokenSource(async () => {
    const response = await fetchImpl(METADATA_TOKEN_URL, {
      headers: { "Metadata-Flavor": "Google" },
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    if (!response.ok) {
      throw new Error(`The metadata server refused a token (HTTP ${response.status}).`);
    }
    return issuedToken(await response.json(), "The metadata server");
  }, options.now);
}

/**
 * A federated access token for an external workload (Vercel), exchanged at
 * Google's Security Token Service for the workload's own OIDC token. IAM grants
 * go to the federated principal directly, so no service account key or
 * impersonation is involved.
 */
export function workloadIdentityAccessToken(options: {
  /** `//iam.googleapis.com/projects/<number>/locations/global/workloadIdentityPools/<pool>/providers/<provider>` */
  audience: string;
  subjectToken: () => Promise<string>;
  fetch?: Fetch;
  now?: () => number;
}): AccessTokenSource {
  if (!isWorkloadIdentityAudience(options.audience)) {
    throw new Error("The workload identity provider name is invalid.");
  }
  const fetchImpl = options.fetch ?? fetch;
  return cachedTokenSource(async () => {
    const response = await fetchImpl(STS_ENDPOINT, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "urn:ietf:params:oauth:grant-type:token-exchange",
        audience: options.audience.trim(),
        scope: CLOUD_PLATFORM_SCOPE,
        requested_token_type: "urn:ietf:params:oauth:token-type:access_token",
        subject_token: await options.subjectToken(),
        subject_token_type: "urn:ietf:params:oauth:token-type:jwt",
      }),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    if (!response.ok) {
      // The body names the reason (audience, attribute condition, expiry) and
      // carries no secret.
      const detail = await response.text().catch(() => "");
      throw new Error(
        `Google STS refused the workload identity exchange (HTTP ${response.status}): ${detail.slice(0, 300)}`,
      );
    }
    return issuedToken(await response.json(), "Google STS");
  }, options.now);
}

// --- Cloud KMS ---------------------------------------------------------------

export interface GcpKmsClient {
  /** Returns the crypto key version that wrapped the data. */
  encrypt(
    keyName: string,
    plaintext: Uint8Array,
    additionalData: Uint8Array,
  ): Promise<{ readonly keyVersionName: string; readonly ciphertext: Buffer }>;
  decrypt(keyName: string, ciphertext: Uint8Array, additionalData: Uint8Array): Promise<Buffer>;
}

function retryable(status: number) {
  return status === 429 || status === 500 || status === 502 || status === 503 || status === 504;
}

/** Jittered exponential backoff before a retry: about 100 ms, then 200 ms. */
function backoff(attempt: number) {
  const base = 100 * 2 ** (attempt - 2);
  return new Promise((resolve) => setTimeout(resolve, base / 2 + Math.random() * base));
}

async function kmsCall(
  fetchImpl: Fetch,
  accessToken: AccessTokenSource,
  url: string,
  body: Record<string, string>,
  operation: string,
): Promise<Record<string, unknown>> {
  let lastError: unknown;
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
    if (attempt > 1) await backoff(attempt);
    // Outside the try: a token failure (a refused STS exchange, no metadata
    // server) is not a KMS network error and is not retried here.
    const token = await accessToken();
    let response: Response;
    try {
      response = await fetchImpl(url, {
        method: "POST",
        headers: {
          authorization: `Bearer ${token}`,
          "content-type": "application/json",
        },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
    } catch (error) {
      lastError = error;
      continue;
    }
    if (response.ok) return (await response.json()) as Record<string, unknown>;
    // The error status (PERMISSION_DENIED, INVALID_ARGUMENT…) is enough to act
    // on; the message can echo resource names, never key material.
    const status = await response
      .json()
      .then((value) => String((value as { error?: { status?: unknown } }).error?.status ?? ""))
      .catch(() => "");
    lastError = new Error(
      `Cloud KMS ${operation} failed (HTTP ${response.status}${status ? ` ${status}` : ""}).`,
    );
    if (!retryable(response.status)) break;
  }
  throw lastError instanceof Error ? lastError : new Error(`Cloud KMS ${operation} failed.`);
}

export function createGcpKmsRestClient(
  accessToken: AccessTokenSource,
  fetchImpl: Fetch = fetch,
): GcpKmsClient {
  return {
    async encrypt(keyName, plaintext, additionalData) {
      const result = await kmsCall(
        fetchImpl,
        accessToken,
        `${KMS_ENDPOINT}/${keyName}:encrypt`,
        {
          plaintext: Buffer.from(plaintext).toString("base64"),
          additionalAuthenticatedData: Buffer.from(additionalData).toString("base64"),
        },
        "encrypt",
      );
      if (typeof result.name !== "string" || typeof result.ciphertext !== "string") {
        throw new Error("Cloud KMS encrypt did not return a ciphertext.");
      }
      return { keyVersionName: result.name, ciphertext: Buffer.from(result.ciphertext, "base64") };
    },
    async decrypt(keyName, ciphertext, additionalData) {
      const result = await kmsCall(
        fetchImpl,
        accessToken,
        `${KMS_ENDPOINT}/${keyName}:decrypt`,
        {
          ciphertext: Buffer.from(ciphertext).toString("base64"),
          additionalAuthenticatedData: Buffer.from(additionalData).toString("base64"),
        },
        "decrypt",
      );
      if (typeof result.plaintext !== "string") {
        throw new Error("Cloud KMS decrypt did not return a data key.");
      }
      return Buffer.from(result.plaintext, "base64");
    },
  };
}

// --- envelope ----------------------------------------------------------------

/** Seal `plaintext` under a fresh data key wrapped by `keyName`. */
export async function sealWithGcpKms(
  client: GcpKmsClient,
  keyName: string,
  plaintext: string,
  context: string,
): Promise<GcpKmsEnvelope & { kmsContextVersion: 2 }> {
  const additionalData = cloudKmsAdditionalData(context);
  const dataKey = randomBytes(DATA_KEY_BYTES);
  try {
    const wrapped = await client.encrypt(keyName, dataKey, additionalData);
    if (!wrapped.keyVersionName.startsWith(`${keyName}/cryptoKeyVersions/`)) {
      throw new Error("Cloud KMS wrapped the data key with an unexpected key.");
    }
    const iv = randomBytes(IV_BYTES);
    const cipher = createCipheriv(ALGORITHM, dataKey, iv);
    cipher.setAAD(Buffer.from(context, "utf8"));
    const ciphertext = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
    return {
      keyProvider: GCP_KMS_PROVIDER,
      keyReference: keyName,
      encryptedDataKey: wrapped.ciphertext.toString("base64"),
      keyVersion: null,
      kmsContextVersion: 2,
      iv: iv.toString("base64"),
      ciphertext: ciphertext.toString("base64"),
      authTag: cipher.getAuthTag().toString("base64"),
    };
  } finally {
    dataKey.fill(0);
  }
}

/**
 * Open an envelope sealed by `sealWithGcpKms`. `expectedKeyName` is the key
 * this reader is configured for: a row naming any other key is refused before
 * Cloud KMS is called, so a re-pointed row cannot steer the reader to a key it
 * was never meant to use.
 */
export async function openWithGcpKms(
  client: GcpKmsClient,
  expectedKeyName: string,
  envelope: GcpKmsEnvelope,
  context: string,
): Promise<string> {
  if (
    envelope.keyProvider !== GCP_KMS_PROVIDER ||
    !envelope.keyReference ||
    !envelope.encryptedDataKey
  ) {
    throw new Error(`The ${envelope.keyProvider} secret provider is not Cloud KMS.`);
  }
  if (envelope.keyReference !== expectedKeyName) {
    throw new Error("Stored secret was wrapped with an unexpected Cloud KMS key.");
  }
  // Only version 2 exists on Google; a missing version is a row from AWS.
  if (envelope.kmsContextVersion !== 2) {
    throw new Error("Cloud KMS secrets must use KMS context version 2.");
  }
  const dataKey = await client.decrypt(
    expectedKeyName,
    Buffer.from(envelope.encryptedDataKey, "base64"),
    cloudKmsAdditionalData(context),
  );
  try {
    if (dataKey.byteLength !== DATA_KEY_BYTES) {
      throw new Error("Cloud KMS decrypt did not return an AES-256 data key.");
    }
    const iv = Buffer.from(envelope.iv, "base64");
    const authTag = Buffer.from(envelope.authTag, "base64");
    // Pinned lengths: GCM would otherwise accept a truncated tag.
    if (iv.byteLength !== IV_BYTES || authTag.byteLength !== AUTH_TAG_BYTES) {
      throw new Error("Stored secret has a malformed IV or authentication tag.");
    }
    const decipher = createDecipheriv(ALGORITHM, dataKey, iv, { authTagLength: AUTH_TAG_BYTES });
    decipher.setAAD(Buffer.from(context, "utf8"));
    decipher.setAuthTag(authTag);
    return Buffer.concat([
      decipher.update(Buffer.from(envelope.ciphertext, "base64")),
      decipher.final(),
    ]).toString("utf8");
  } finally {
    dataKey.fill(0);
  }
}
