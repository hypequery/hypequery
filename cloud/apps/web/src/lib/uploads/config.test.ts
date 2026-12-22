import { describe, expect, it } from "vitest";

import { uploadConfiguration } from "./config";
import { uploadConnectOrigin } from "./connect-origin";

describe("uploadConfiguration", () => {
  it("is off with no bucket", () => {
    expect(uploadConfiguration({})).toBeNull();
    expect(uploadConnectOrigin({})).toBeNull();
  });

  it("reads a Cloud Storage bucket, with no region or key", () => {
    const environment = { NODE_ENV: "production", UPLOAD_GCS_BUCKET: "hypequery-prod-uploads" };
    expect(uploadConfiguration(environment)).toMatchObject({
      provider: "gcs",
      bucket: "hypequery-prod-uploads",
      postExpiresSeconds: 600,
    });
    expect(uploadConnectOrigin(environment)).toBe(
      "https://hypequery-prod-uploads.storage.googleapis.com",
    );
  });

  it("refuses both buckets and a bad bucket name", () => {
    expect(() =>
      uploadConfiguration({ UPLOAD_GCS_BUCKET: "a-b-c", UPLOAD_S3_BUCKET: "x" }),
    ).toThrow(/not both/);
    expect(() => uploadConfiguration({ UPLOAD_GCS_BUCKET: "Bad_Bucket" })).toThrow(/invalid/);
  });

  it("still reads S3, and allows its bucket origin", () => {
    const environment = { UPLOAD_S3_BUCKET: "hq-uploads", UPLOAD_S3_REGION: "eu-west-1" };
    expect(uploadConfiguration(environment)).toMatchObject({ provider: "s3", region: "eu-west-1" });
    expect(uploadConnectOrigin(environment)).toBe("https://hq-uploads.s3.eu-west-1.amazonaws.com");
    expect(
      uploadConnectOrigin({ ...environment, UPLOAD_S3_ENDPOINT: "http://localhost:9000" }),
    ).toBe("http://localhost:9000");
    // An endpoint the CSP builder would refuse turns the origin off, never the page.
    expect(
      uploadConnectOrigin({ ...environment, UPLOAD_S3_ENDPOINT: "http://minio:9000" }),
    ).toBeNull();
  });
});
