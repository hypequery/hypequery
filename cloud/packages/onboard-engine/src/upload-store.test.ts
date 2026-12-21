import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";

import { SAFE_IDENTIFIER } from "./introspection";
import {
  isUploadReaderPasswordHash,
  newUploadReaderPassword,
  uploadDatabaseName,
  uploadReaderPasswordHash,
} from "./upload-store";

describe("upload store names", () => {
  it("is up_ and the project UUID without hyphens", () => {
    expect(uploadDatabaseName("018F2C6E-7B1A-7D90-8123-456789ABCDEF")).toBe(
      "up_018f2c6e7b1a7d908123456789abcdef",
    );
    expect(SAFE_IDENTIFIER.test(uploadDatabaseName("018f2c6e-7b1a-7d90-8123-456789abcdef"))).toBe(
      true,
    );
  });

  it("refuses anything but a UUID", () => {
    expect(() => uploadDatabaseName("x`; DROP")).toThrow();
    expect(() => uploadDatabaseName("")).toThrow();
  });
});

describe("reader password hash", () => {
  it("is SHA-256 of the password then the salt", () => {
    const password = newUploadReaderPassword();
    const { sha256, salt } = uploadReaderPasswordHash(password);
    expect(sha256).toBe(
      createHash("sha256")
        .update(password + salt)
        .digest("hex"),
    );
    expect(isUploadReaderPasswordHash({ sha256, salt })).toBe(true);
    expect(password).toMatch(/^[A-Za-z0-9_-]{43}$/);
  });

  it("refuses non-hex values", () => {
    expect(isUploadReaderPasswordHash({ sha256: "'".repeat(64), salt: "00".repeat(8) })).toBe(
      false,
    );
    expect(isUploadReaderPasswordHash({ sha256: "a".repeat(64), salt: "x" })).toBe(false);
  });
});
