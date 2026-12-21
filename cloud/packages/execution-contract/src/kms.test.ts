import { describe, expect, it } from "vitest";
import { cloudKmsEncryptionContext, kmsContextVersionOf, kmsPurposeOf } from "./kms.js";

describe("Cloud KMS encryption context", () => {
  // Pinned: every legacy data key was generated under this exact context.
  // Changing it makes those secrets undecryptable until they are re-wrapped.
  it("is stable for version 1 secrets", () => {
    expect(cloudKmsEncryptionContext("clickhouse-credentials:org-1:env-1", 1)).toEqual({
      Application: "hypequery-cloud",
      ContextHash: "0fcb6d5e171334d329aeb5e4007f003442b49eda9610211c056afc264a15e7ad",
    });
  });

  it("puts purpose and scope in the clear from version 2, so IAM and CloudTrail can see them", () => {
    expect(cloudKmsEncryptionContext("clickhouse-credentials:org-1:env-1", 2)).toEqual({
      Application: "hypequery-cloud",
      Purpose: "clickhouse-credentials",
      Scope: "org-1:env-1",
    });
    expect(cloudKmsEncryptionContext("embed-oidc-client-secret:env-9", 2)).toEqual({
      Application: "hypequery-cloud",
      Purpose: "embed-oidc-client-secret",
      Scope: "env-9",
    });
  });

  it.each(["", "no-separator", ":org-1", "Bad_Purpose:org-1", "clickhouse-credentials:"])(
    "refuses a context without a purpose prefix: %j",
    (context) => {
      expect(() => kmsPurposeOf(context)).toThrow("purpose");
      expect(() => cloudKmsEncryptionContext(context, 2)).toThrow("purpose");
    },
  );

  it("reads the stored version column, null being legacy", () => {
    expect(kmsContextVersionOf(null)).toBe(1);
    expect(kmsContextVersionOf(undefined)).toBe(1);
    expect(kmsContextVersionOf(1)).toBe(1);
    expect(kmsContextVersionOf(2)).toBe(2);
    expect(() => kmsContextVersionOf(3)).toThrow("Unknown");
  });
});
