/// <reference types="node" />
// Server-only: exported as `@hypequery-app/execution-contract/gcs`.
//
// Google Cloud Storage for hosted CSV uploads (decision 0023 on Google Cloud).
// The web tier signs a POST policy for the browser; the ingest worker reads,
// checks and deletes objects, and signs a short-lived GET URL that ClickHouse
// reads with `url(…)`. Nothing holds a key: signatures come from IAM's
// `signBlob` as the attached service account, and API calls use the metadata
// server's token (`metadataServerAccessToken`).
//
// The V4 signing formats follow
// https://cloud.google.com/storage/docs/authentication/signatures and
// https://cloud.google.com/storage/docs/authentication/signatures#policy-document.
import { createHash } from "node:crypto";
import type { AccessTokenSource } from "./gcp-kms.js";

export const GCS_HOST = "storage.googleapis.com";
export const GCS_ORIGIN = `https://${GCS_HOST}`;
const ALGORITHM = "GOOG4-RSA-SHA256";
const IAM_CREDENTIALS = "https://iamcredentials.googleapis.com/v1";
const METADATA_EMAIL_URL =
  "http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/email";
const REQUEST_TIMEOUT_MS = 10_000;
/** V4 signatures are valid for at most seven days. */
const MAX_EXPIRES_SECONDS = 7 * 24 * 60 * 60;

/** Bucket names: lowercase letters, digits, `-`, `_` and `.`, 3 to 63 characters. */
const BUCKET = /^[a-z0-9][a-z0-9._-]{1,61}[a-z0-9]$/;

type Fetch = typeof fetch;

/**
 * The origin browsers POST a bucket's uploads to: the bucket's own host, so
 * a page's CSP can allow this one bucket rather than all of Cloud Storage.
 * A name with dots can't be a TLS host label, so it stays path-style.
 */
export function gcsBucketOrigin(bucket: string): string {
  return bucket.includes(".") ? GCS_ORIGIN : `https://${bucket}.${GCS_HOST}`;
}

export function isGcsBucketName(value: string | undefined): boolean {
  return BUCKET.test(value?.trim() ?? "") && !value!.includes("..");
}

/** Signs bytes as a service account; returns the raw RSA-SHA256 signature. */
export interface BlobSigner {
  readonly email: () => Promise<string>;
  readonly sign: (payload: Buffer) => Promise<Buffer>;
}

/**
 * The attached service account signs with IAM `signBlob`. It needs
 * `iam.serviceAccounts.signBlob` on itself (Service Account Token Creator,
 * granted on that one account).
 */
export function iamBlobSigner(options: {
  readonly accessToken: AccessTokenSource;
  readonly email?: string;
  readonly fetch?: Fetch;
}): BlobSigner {
  const fetchImpl = options.fetch ?? fetch;
  let email: Promise<string> | undefined = options.email
    ? Promise.resolve(options.email)
    : undefined;
  const serviceAccountEmail = () => {
    email ??= (async () => {
      const response = await fetchImpl(METADATA_EMAIL_URL, {
        headers: { "Metadata-Flavor": "Google" },
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
      if (!response.ok) {
        throw new Error(`The metadata server refused the account email (HTTP ${response.status}).`);
      }
      const value = (await response.text()).trim();
      if (!value.includes("@")) throw new Error("The metadata server returned no account email.");
      return value;
    })().catch((error: unknown) => {
      email = undefined;
      throw error;
    });
    return email;
  };
  return {
    email: serviceAccountEmail,
    async sign(payload) {
      const account = await serviceAccountEmail();
      const response = await fetchImpl(
        `${IAM_CREDENTIALS}/projects/-/serviceAccounts/${encodeURIComponent(account)}:signBlob`,
        {
          method: "POST",
          headers: {
            Authorization: `Bearer ${await options.accessToken()}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ payload: payload.toString("base64") }),
          signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        },
      );
      if (!response.ok) {
        throw new Error(`IAM refused to sign for the upload bucket (HTTP ${response.status}).`);
      }
      const body = (await response.json()) as { signedBlob?: unknown };
      if (typeof body.signedBlob !== "string" || !body.signedBlob) {
        throw new Error("IAM returned no signature.");
      }
      return Buffer.from(body.signedBlob, "base64");
    },
  };
}

/** RFC 3986 encoding, as V4 canonical requests need: only A–Z a–z 0–9 - . _ ~ stay. */
function rfc3986(value: string) {
  return encodeURIComponent(value).replace(
    /[!'()*]/g,
    (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`,
  );
}

/** An object's path: each segment encoded, `/` kept. */
export function gcsObjectPath(bucket: string, key: string) {
  return `/${rfc3986(bucket)}/${key.split("/").map(rfc3986).join("/")}`;
}

/** `20261126T101500Z` and `20261126`. */
function timestamps(now: Date) {
  const dateTime = now
    .toISOString()
    .replace(/[-:]/g, "")
    .replace(/\.\d{3}/, "");
  return { dateTime, date: dateTime.slice(0, 8) };
}

function expiresSeconds(value: number) {
  if (!Number.isSafeInteger(value) || value < 1 || value > MAX_EXPIRES_SECONDS) {
    throw new Error("A V4 signature lasts between 1 second and 7 days.");
  }
  return value;
}

/**
 * A V4 signed URL for one GET of one object. Only the `host` header is
 * signed, so ClickHouse can add a `Range` header; it can't make a HEAD
 * request (the method is signed), so reads set `http_make_head_request = 0`.
 */
export async function signedGcsReadUrl(
  signer: BlobSigner,
  {
    bucket,
    key,
    expiresInSeconds,
    now = new Date(),
  }: {
    readonly bucket: string;
    readonly key: string;
    readonly expiresInSeconds: number;
    readonly now?: Date;
  },
): Promise<string> {
  const { dateTime, date } = timestamps(now);
  const scope = `${date}/auto/storage/goog4_request`;
  const query: [string, string][] = [
    ["X-Goog-Algorithm", ALGORITHM],
    ["X-Goog-Credential", `${await signer.email()}/${scope}`],
    ["X-Goog-Date", dateTime],
    ["X-Goog-Expires", String(expiresSeconds(expiresInSeconds))],
    ["X-Goog-SignedHeaders", "host"],
  ];
  const canonicalQuery = query
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([name, value]) => `${rfc3986(name)}=${rfc3986(value)}`)
    .join("&");
  const path = gcsObjectPath(bucket, key);
  const canonicalRequest = [
    "GET",
    path,
    canonicalQuery,
    `host:${GCS_HOST}\n`,
    "host",
    "UNSIGNED-PAYLOAD",
  ].join("\n");
  const stringToSign = [
    ALGORITHM,
    dateTime,
    scope,
    createHash("sha256").update(canonicalRequest).digest("hex"),
  ].join("\n");
  const signature = (await signer.sign(Buffer.from(stringToSign, "utf8"))).toString("hex");
  return `${GCS_ORIGIN}${path}?${canonicalQuery}&X-Goog-Signature=${signature}`;
}

export interface GcsPostPolicy {
  readonly url: string;
  readonly fields: Readonly<Record<string, string>>;
}

/**
 * A V4 POST policy for one object: the key is fixed and the size capped, so
 * the browser uploads straight to the bucket and only this file fits.
 */
export async function signedGcsPostPolicy(
  signer: BlobSigner,
  {
    bucket,
    key,
    maxBytes,
    expiresInSeconds,
    now = new Date(),
  }: {
    readonly bucket: string;
    readonly key: string;
    readonly maxBytes: number;
    readonly expiresInSeconds: number;
    readonly now?: Date;
  },
): Promise<GcsPostPolicy> {
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 1) throw new Error("maxBytes is invalid.");
  const { dateTime, date } = timestamps(now);
  const credential = `${await signer.email()}/${date}/auto/storage/goog4_request`;
  const expiration = new Date(now.getTime() + expiresSeconds(expiresInSeconds) * 1000)
    .toISOString()
    .replace(/\.\d{3}Z$/, "Z");
  const policy = Buffer.from(
    JSON.stringify({
      conditions: [
        { bucket },
        { key },
        { "x-goog-date": dateTime },
        { "x-goog-credential": credential },
        { "x-goog-algorithm": ALGORITHM },
        ["content-length-range", 1, maxBytes],
      ],
      expiration,
    }),
    "utf8",
  ).toString("base64");
  const signature = (await signer.sign(Buffer.from(policy, "utf8"))).toString("hex");
  return {
    url: bucket.includes(".") ? `${GCS_ORIGIN}/${rfc3986(bucket)}/` : `${gcsBucketOrigin(bucket)}/`,
    fields: {
      key,
      "x-goog-algorithm": ALGORITHM,
      "x-goog-credential": credential,
      "x-goog-date": dateTime,
      policy,
      "x-goog-signature": signature,
    },
  };
}

/** The uploaded files, as the ingest worker reads and deletes them (JSON API). */
export interface GcsObjects {
  /** The first `bytes` bytes, or null when the object doesn't exist. */
  readStart(key: string, bytes: number): Promise<Uint8Array | null>;
  exists(key: string): Promise<boolean>;
  /** Idempotent: deleting a missing object succeeds. */
  delete(key: string): Promise<void>;
}

export function gcsObjects(options: {
  readonly bucket: string;
  readonly accessToken: AccessTokenSource;
  readonly fetch?: Fetch;
  readonly timeoutMs?: number;
}): GcsObjects {
  const fetchImpl = options.fetch ?? fetch;
  const timeoutMs = options.timeoutMs ?? 60_000;
  const objectUrl = (key: string) =>
    `${GCS_ORIGIN}/storage/v1/b/${encodeURIComponent(options.bucket)}/o/${encodeURIComponent(key)}`;
  const call = async (url: string, init: RequestInit = {}) =>
    fetchImpl(url, {
      ...init,
      headers: {
        ...(init.headers as Record<string, string> | undefined),
        Authorization: `Bearer ${await options.accessToken()}`,
      },
      signal: AbortSignal.timeout(timeoutMs),
    });
  const refused = (what: string, response: Response) =>
    new Error(`Cloud Storage refused to ${what} an upload (HTTP ${response.status}).`);
  return {
    async readStart(key, bytes) {
      const response = await call(`${objectUrl(key)}?alt=media`, {
        headers: { Range: `bytes=0-${bytes - 1}` },
      });
      if (response.status === 404) return null;
      // An empty object has no byte 0.
      if (response.status === 416) return new Uint8Array();
      if (!response.ok) throw refused("read", response);
      return new Uint8Array(await response.arrayBuffer());
    },
    async exists(key) {
      const response = await call(`${objectUrl(key)}?fields=name`);
      if (response.status === 404) return false;
      if (!response.ok) throw refused("check", response);
      await response.body?.cancel();
      return true;
    },
    async delete(key) {
      const response = await call(objectUrl(key), { method: "DELETE" });
      if (response.ok || response.status === 404) {
        await response.body?.cancel();
        return;
      }
      throw refused("delete", response);
    },
  };
}
