import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import {
  cloudKmsAdditionalData,
  createGcpKmsRestClient,
  gcpCryptoKeyName,
  metadataServerAccessToken,
  openWithGcpKms,
  sealWithGcpKms,
  workloadIdentityAccessToken,
  type GcpKmsClient,
} from "./gcp-kms.js";

const KEY =
  "projects/hypequery-prod/locations/europe-west3/keyRings/hypequery/cryptoKeys/clickhouse-credentials";
const OTHER_KEY =
  "projects/hypequery-prod/locations/europe-west3/keyRings/hypequery/cryptoKeys/web-secrets";
const CONTEXT = "clickhouse-credentials:org-1:project-1";
const AUDIENCE =
  "//iam.googleapis.com/projects/123456789/locations/global/workloadIdentityPools/vercel/providers/vercel";

/** Behaves like Cloud KMS: AES-GCM per key, bound to the additional data. */
function fakeKms(): GcpKmsClient & { calls: string[] } {
  const keys = new Map<string, Buffer>();
  const keyFor = (name: string) => {
    if (!keys.has(name)) keys.set(name, randomBytes(32));
    return keys.get(name)!;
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
      const blob = Buffer.from(ciphertext);
      const decipher = createDecipheriv("aes-256-gcm", keyFor(keyName), blob.subarray(0, 12));
      decipher.setAAD(aad);
      decipher.setAuthTag(blob.subarray(12, 28));
      return Buffer.concat([decipher.update(blob.subarray(28)), decipher.final()]);
    },
  };
}

describe("Cloud KMS additional data", () => {
  // Pinned: every Google data key is wrapped under these exact bytes.
  it("is the sorted version 2 context map", () => {
    expect(cloudKmsAdditionalData(CONTEXT).toString("utf8")).toBe(
      '{"Application":"hypequery-cloud","Purpose":"clickhouse-credentials","Scope":"org-1:project-1"}',
    );
  });
});

describe("gcpCryptoKeyName", () => {
  it("accepts a crypto key and refuses a key version or a bare id", () => {
    expect(gcpCryptoKeyName(` ${KEY} `, "X")).toBe(KEY);
    expect(() => gcpCryptoKeyName(`${KEY}/cryptoKeyVersions/1`, "X")).toThrow("X must be");
    expect(() => gcpCryptoKeyName("clickhouse-credentials", "X")).toThrow("X must be");
  });
});

describe("Cloud KMS envelope", () => {
  it("round-trips under the same key and context", async () => {
    const kms = fakeKms();
    // Long enough that random base64 can't hold it, or its encoding, by chance.
    const secret = '{"password":"correct horse battery staple"}';
    const sealed = await sealWithGcpKms(kms, KEY, secret, CONTEXT);
    expect(sealed).toMatchObject({
      keyProvider: "gcp-kms",
      keyReference: KEY,
      keyVersion: null,
      kmsContextVersion: 2,
    });
    expect(sealed.ciphertext).not.toContain(Buffer.from(secret).toString("base64").slice(0, 16));
    expect(Buffer.from(sealed.ciphertext, "base64").toString("utf8")).not.toContain("horse");
    await expect(openWithGcpKms(kms, KEY, sealed, CONTEXT)).resolves.toBe(secret);
  });

  it("fails to unwrap under another organisation's context", async () => {
    const kms = fakeKms();
    const sealed = await sealWithGcpKms(kms, KEY, "secret", CONTEXT);
    await expect(
      openWithGcpKms(kms, KEY, sealed, "clickhouse-credentials:org-2:project-1"),
    ).rejects.toThrow();
  });

  it("refuses a row naming another key before calling Cloud KMS", async () => {
    const kms = fakeKms();
    const sealed = await sealWithGcpKms(kms, OTHER_KEY, "secret", CONTEXT);
    kms.calls.length = 0;
    await expect(openWithGcpKms(kms, KEY, sealed, CONTEXT)).rejects.toThrow(
      "unexpected Cloud KMS key",
    );
    expect(kms.calls).toEqual([]);
  });

  it("refuses AWS rows and rows without context version 2", async () => {
    const kms = fakeKms();
    const sealed = await sealWithGcpKms(kms, KEY, "secret", CONTEXT);
    await expect(
      openWithGcpKms(kms, KEY, { ...sealed, keyProvider: "aws-kms" }, CONTEXT),
    ).rejects.toThrow("not Cloud KMS");
    await expect(
      openWithGcpKms(kms, KEY, { ...sealed, kmsContextVersion: null }, CONTEXT),
    ).rejects.toThrow("version 2");
  });

  it("refuses a truncated authentication tag", async () => {
    const kms = fakeKms();
    const sealed = await sealWithGcpKms(kms, KEY, "secret", CONTEXT);
    const short = Buffer.from(sealed.authTag, "base64").subarray(0, 4).toString("base64");
    await expect(openWithGcpKms(kms, KEY, { ...sealed, authTag: short }, CONTEXT)).rejects.toThrow(
      "malformed IV or authentication tag",
    );
  });

  it("refuses a wrap reported under a different key", async () => {
    const kms = fakeKms();
    const lying: GcpKmsClient = {
      ...kms,
      encrypt: async (_key, plaintext, aad) => kms.encrypt(OTHER_KEY, plaintext, aad),
    };
    await expect(sealWithGcpKms(lying, KEY, "secret", CONTEXT)).rejects.toThrow("unexpected key");
  });
});

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

describe("Cloud KMS REST client", () => {
  it("posts base64 plaintext and additional data with the bearer token", async () => {
    const fetchMock = vi.fn<typeof fetch>(async () =>
      jsonResponse({
        name: `${KEY}/cryptoKeyVersions/3`,
        ciphertext: Buffer.from("wrapped").toString("base64"),
      }),
    );
    const client = createGcpKmsRestClient(async () => "token-1", fetchMock as typeof fetch);
    const result = await client.encrypt(KEY, Buffer.from("dek"), Buffer.from("aad"));
    expect(result.keyVersionName).toBe(`${KEY}/cryptoKeyVersions/3`);
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe(`https://cloudkms.googleapis.com/v1/${KEY}:encrypt`);
    expect((init?.headers as Record<string, string>).authorization).toBe("Bearer token-1");
    expect(JSON.parse(String(init?.body))).toEqual({
      plaintext: Buffer.from("dek").toString("base64"),
      additionalAuthenticatedData: Buffer.from("aad").toString("base64"),
    });
  });

  it("retries a 503 and gives up on a 403 with its status", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse({ error: { status: "UNAVAILABLE" } }, 503))
      .mockResolvedValueOnce(jsonResponse({ plaintext: Buffer.from("k").toString("base64") }));
    const client = createGcpKmsRestClient(async () => "t", fetchMock as typeof fetch);
    await expect(client.decrypt(KEY, Buffer.from("c"), Buffer.from("a"))).resolves.toEqual(
      Buffer.from("k"),
    );

    const denied = vi.fn(async () => jsonResponse({ error: { status: "PERMISSION_DENIED" } }, 403));
    const deniedClient = createGcpKmsRestClient(async () => "t", denied as typeof fetch);
    await expect(deniedClient.decrypt(KEY, Buffer.from("c"), Buffer.from("a"))).rejects.toThrow(
      "HTTP 403 PERMISSION_DENIED",
    );
    expect(denied).toHaveBeenCalledTimes(1);
  });
});

describe("Cloud KMS REST client token failures", () => {
  it("doesn't retry a failed token exchange as a KMS error", async () => {
    const fetchMock = vi.fn<typeof fetch>();
    const token = vi.fn(async () => {
      throw new Error("Google STS token exchange failed (HTTP 400).");
    });
    const client = createGcpKmsRestClient(token, fetchMock as typeof fetch);
    await expect(client.decrypt(KEY, Buffer.from("c"), Buffer.from("a"))).rejects.toThrow(
      "token exchange failed",
    );
    expect(token).toHaveBeenCalledTimes(1);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("access tokens", () => {
  it("caches the metadata server token until a minute before expiry", async () => {
    let now = 0;
    const fetchMock = vi.fn(async () =>
      jsonResponse({ access_token: `t${fetchMock.mock.calls.length}`, expires_in: 3600 }),
    );
    const source = metadataServerAccessToken({ fetch: fetchMock as typeof fetch, now: () => now });
    expect(await source()).toBe("t1");
    now = 3_500_000;
    expect(await source()).toBe("t1");
    now = 3_541_000;
    expect(await source()).toBe("t2");
    expect((fetchMock.mock.calls[0] as unknown[])[1]).toMatchObject({
      headers: { "Metadata-Flavor": "Google" },
    });
  });

  it("exchanges the Vercel OIDC token at Google STS for the pool's audience", async () => {
    const fetchMock = vi.fn<typeof fetch>(async () =>
      jsonResponse({ access_token: "federated", expires_in: 3600 }),
    );
    const source = workloadIdentityAccessToken({
      audience: AUDIENCE,
      subjectToken: async () => "vercel-jwt",
      fetch: fetchMock as typeof fetch,
    });
    expect(await source()).toBe("federated");
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe("https://sts.googleapis.com/v1/token");
    const form = new URLSearchParams(String(init?.body));
    expect(form.get("audience")).toBe(AUDIENCE);
    expect(form.get("subject_token")).toBe("vercel-jwt");
    expect(form.get("subject_token_type")).toBe("urn:ietf:params:oauth:token-type:jwt");
  });

  it("refuses a malformed workload identity provider name", () => {
    expect(() =>
      workloadIdentityAccessToken({ audience: "vercel", subjectToken: async () => "" }),
    ).toThrow("workload identity provider");
  });
});
