import { describe, expect, it } from "vitest";
import { uploadObjectUrl, uploadSource } from "./s3.js";

const KEY = "uploads/018f2c6e-7b1a-7d90-8123-456789abcdef/a b.csv";

describe("uploadSource", () => {
  it("reads through the role ClickHouse assumes in production", () => {
    const source = uploadSource(
      { bucket: "hq-uploads", region: "eu-west-1", roleArn: "arn:aws:iam::123456789012:role/r" },
      KEY,
    );
    expect(source({ format: "CSV", structure: "c1 Nullable(String)" })).toBe(
      "s3('https://hq-uploads.s3.eu-west-1.amazonaws.com/uploads/018f2c6e-7b1a-7d90-8123-456789abcdef/a%20b.csv', 'CSV', 'c1 Nullable(String)', extra_credentials(role_arn = 'arn:aws:iam::123456789012:role/r'))",
    );
    expect(source({ format: "TSV" })).toMatch(/^s3\('https:[^']+', 'TSV', extra_credentials/);
  });

  it("uses static keys and ClickHouse's own endpoint locally", () => {
    const source = uploadSource(
      {
        bucket: "b",
        region: "us-east-1",
        endpoint: "http://localhost:19000",
        clickhouseEndpoint: "http://s3:9000/",
        credentials: { accessKeyId: "k", secretAccessKey: "s'x" },
      },
      "k.csv",
    );
    expect(source({ format: "CSV" })).toBe("s3('http://s3:9000/b/k.csv', 'k', 's\\'x', 'CSV')");
  });

  it("quotes every literal", () => {
    expect(uploadObjectUrl({ bucket: "b", region: "r", endpoint: "http://h" }, "a'/b")).toBe(
      "http://h/b/a'/b",
    );
    const source = uploadSource(
      {
        bucket: "b",
        region: "r",
        endpoint: "http://h",
        credentials: { accessKeyId: "k", secretAccessKey: "s" },
      },
      "a'",
    );
    expect(source({ format: "CSV", structure: "c1 String') --" })).toBe(
      "s3('http://h/b/a\\'', 'k', 's', 'CSV', 'c1 String\\') --')",
    );
  });
});
