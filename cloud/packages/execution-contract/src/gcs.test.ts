import { createHash, createVerify, generateKeyPairSync, sign } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import {
  gcsBucketOrigin,
  gcsObjectPath,
  gcsObjects,
  iamBlobSigner,
  isGcsBucketName,
  signedGcsPostPolicy,
  signedGcsReadUrl,
  type BlobSigner,
} from "./gcs.js";

const EMAIL = "hypequery-ingest@hypequery-prod.iam.gserviceaccount.com";
const NOW = new Date("2026-11-26T10:15:00.123Z");

function recordingSigner() {
  const payloads: string[] = [];
  const signer: BlobSigner = {
    email: async () => EMAIL,
    sign: async (payload) => {
      payloads.push(payload.toString("utf8"));
      return Buffer.from([0xab, 0xcd]);
    },
  };
  return { signer, payloads };
}

describe("signedGcsReadUrl", () => {
  it("signs the V4 canonical request for one GET", async () => {
    const { signer, payloads } = recordingSigner();
    const url = await signedGcsReadUrl(signer, {
      bucket: "hq-uploads",
      key: "uploads/org 1/a+b (1).csv",
      expiresInSeconds: 3600,
      now: NOW,
    });
    const query =
      "X-Goog-Algorithm=GOOG4-RSA-SHA256" +
      "&X-Goog-Credential=hypequery-ingest%40hypequery-prod.iam.gserviceaccount.com%2F20261126%2Fauto%2Fstorage%2Fgoog4_request" +
      "&X-Goog-Date=20261126T101500Z&X-Goog-Expires=3600&X-Goog-SignedHeaders=host";
    const path = "/hq-uploads/uploads/org%201/a%2Bb%20%281%29.csv";
    expect(url).toBe(`https://storage.googleapis.com${path}?${query}&X-Goog-Signature=abcd`);
    const canonical = [
      "GET",
      path,
      query,
      "host:storage.googleapis.com\n",
      "host",
      "UNSIGNED-PAYLOAD",
    ].join("\n");
    expect(payloads).toEqual([
      [
        "GOOG4-RSA-SHA256",
        "20261126T101500Z",
        "20261126/auto/storage/goog4_request",
        createHash("sha256").update(canonical).digest("hex"),
      ].join("\n"),
    ]);
  });

  it("refuses an expiry past seven days", async () => {
    const { signer } = recordingSigner();
    await expect(
      signedGcsReadUrl(signer, { bucket: "b-1", key: "k", expiresInSeconds: 604_801 }),
    ).rejects.toThrow("7 days");
  });
});

describe("signedGcsPostPolicy", () => {
  it("fixes the key, caps the size and signs the encoded policy", async () => {
    const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
    const signer: BlobSigner = {
      email: async () => EMAIL,
      sign: async (payload) => sign("RSA-SHA256", payload, privateKey),
    };
    const post = await signedGcsPostPolicy(signer, {
      bucket: "hq-uploads",
      key: "uploads/o/p/u.csv",
      maxBytes: 100,
      expiresInSeconds: 600,
      now: NOW,
    });
    expect(post.url).toBe("https://hq-uploads.storage.googleapis.com/");
    expect(Object.keys(post.fields).sort()).toEqual([
      "key",
      "policy",
      "x-goog-algorithm",
      "x-goog-credential",
      "x-goog-date",
      "x-goog-signature",
    ]);
    expect(JSON.parse(Buffer.from(post.fields.policy!, "base64").toString("utf8"))).toEqual({
      conditions: [
        { bucket: "hq-uploads" },
        { key: "uploads/o/p/u.csv" },
        { "x-goog-date": "20261126T101500Z" },
        { "x-goog-credential": `${EMAIL}/20261126/auto/storage/goog4_request` },
        { "x-goog-algorithm": "GOOG4-RSA-SHA256" },
        ["content-length-range", 1, 100],
      ],
      expiration: "2026-11-26T10:25:00Z",
    });
    const verify = createVerify("RSA-SHA256");
    verify.update(post.fields.policy!);
    expect(verify.verify(publicKey, Buffer.from(post.fields["x-goog-signature"]!, "hex"))).toBe(
      true,
    );
  });
});

describe("iamBlobSigner", () => {
  it("signs as the metadata server's account through IAM signBlob", async () => {
    const fetch = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      if (String(url).includes("/email")) return new Response(`${EMAIL}\n`);
      expect(String(url)).toBe(
        `https://iamcredentials.googleapis.com/v1/projects/-/serviceAccounts/${encodeURIComponent(EMAIL)}:signBlob`,
      );
      expect((init?.headers as Record<string, string>).Authorization).toBe("Bearer t");
      expect(JSON.parse(String(init?.body))).toEqual({
        payload: Buffer.from("hi").toString("base64"),
      });
      return Response.json({ signedBlob: Buffer.from([1, 2]).toString("base64") });
    });
    const signer = iamBlobSigner({
      accessToken: async () => "t",
      fetch: fetch as typeof globalThis.fetch,
    });
    expect(await signer.sign(Buffer.from("hi"))).toEqual(Buffer.from([1, 2]));
    await signer.sign(Buffer.from("hi"));
    // The email is fetched once.
    expect(fetch.mock.calls.filter(([url]) => String(url).includes("/email"))).toHaveLength(1);
  });

  it("names no payload when IAM refuses", async () => {
    const fetch = vi.fn(async () => new Response("denied", { status: 403 }));
    const signer = iamBlobSigner({ accessToken: async () => "t", email: EMAIL, fetch });
    await expect(signer.sign(Buffer.from("secret"))).rejects.toThrow("HTTP 403");
  });
});

describe("gcsObjects", () => {
  const objects = (respond: (url: string, init?: RequestInit) => Response) =>
    gcsObjects({
      bucket: "hq-uploads",
      accessToken: async () => "t",
      fetch: (async (url: string | URL | Request, init?: RequestInit) =>
        respond(String(url), init)) as typeof fetch,
    });

  it("reads the start of an object with a range", async () => {
    let seen: { url: string; range: string | undefined } | undefined;
    const store = objects((url, init) => {
      seen = { url, range: (init?.headers as Record<string, string>).Range };
      return new Response("id,name\n");
    });
    expect(new TextDecoder().decode((await store.readStart("uploads/a b.csv", 64))!)).toBe(
      "id,name\n",
    );
    expect(seen).toEqual({
      url: "https://storage.googleapis.com/storage/v1/b/hq-uploads/o/uploads%2Fa%20b.csv?alt=media",
      range: "bytes=0-63",
    });
  });

  it("treats a missing object as missing and a deleted one as deleted", async () => {
    const missing = objects(() => new Response("", { status: 404 }));
    expect(await missing.readStart("k", 10)).toBeNull();
    expect(await missing.exists("k")).toBe(false);
    await expect(missing.delete("k")).resolves.toBeUndefined();
  });

  it("throws on any other failure", async () => {
    const broken = objects(() => new Response("", { status: 403 }));
    await expect(broken.exists("k")).rejects.toThrow("HTTP 403");
    await expect(broken.delete("k")).rejects.toThrow("HTTP 403");
  });
});

describe("names", () => {
  it("posts to the bucket's own host unless its name has dots", () => {
    expect(gcsBucketOrigin("hypequery-prod-uploads")).toBe(
      "https://hypequery-prod-uploads.storage.googleapis.com",
    );
    expect(gcsBucketOrigin("uploads.example.com")).toBe("https://storage.googleapis.com");
  });

  it("checks bucket names", () => {
    expect(isGcsBucketName("hypequery-prod-uploads")).toBe(true);
    expect(isGcsBucketName("Upper")).toBe(false);
    expect(isGcsBucketName("a..b")).toBe(false);
    expect(isGcsBucketName(undefined)).toBe(false);
  });

  it("encodes each path segment", () => {
    expect(gcsObjectPath("b", "a/b c/d*")).toBe("/b/a/b%20c/d%2A");
  });
});
