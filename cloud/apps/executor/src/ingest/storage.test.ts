import { describe, expect, it } from "vitest";
import { gcsUploadSource, uploadStorage } from "./storage.js";

describe("gcsUploadSource", () => {
  const url = "https://storage.googleapis.com/b/uploads/k.csv?X-Goog-Signature=ab'cd";

  it("reads the signed URL with url(), every argument a string literal", () => {
    const source = gcsUploadSource(url);
    expect(source({ format: "CSVWithNames" })).toBe(
      "url('https://storage.googleapis.com/b/uploads/k.csv?X-Goog-Signature=ab\\'cd', 'CSVWithNames')",
    );
    expect(source({ format: "TSVWithNames", structure: "c1 Nullable(String)" })).toBe(
      "url('https://storage.googleapis.com/b/uploads/k.csv?X-Goog-Signature=ab\\'cd', 'TSVWithNames', 'c1 Nullable(String)')",
    );
  });
});

describe("uploadStorage", () => {
  it("turns off ClickHouse's HEAD request for Cloud Storage only", () => {
    expect(
      uploadStorage({ provider: "gcs", bucket: "hq-uploads", signedUrlSeconds: 3600 })
        .adminSettings,
    ).toEqual({ http_make_head_request: "0" });
    expect(
      uploadStorage({ provider: "s3", bucket: "hq-uploads", region: "eu-west-1", roleArn: "r" })
        .adminSettings,
    ).toEqual({});
  });
});
