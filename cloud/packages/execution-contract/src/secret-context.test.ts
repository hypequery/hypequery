import { describe, expect, it } from "vitest";
import {
  clickHouseSecretEncryptionContext,
  clickHouseSecretId,
  newClickHouseSecretEncryptionContext,
} from "./secret-context.js";
import { cloudKmsEncryptionContext } from "./kms.js";

const project = { projectId: "project-1", legacyBindingId: null };
const migrated = { projectId: "project-1", legacyBindingId: "env-1" };

describe("ClickHouse secret owner context", () => {
  it("derives a new secret's ID and context from its project", () => {
    expect(clickHouseSecretId("project-1")).toBe("clickhouse-credentials:project-1");
    expect(newClickHouseSecretEncryptionContext("org-1", "project-1")).toBe(
      "clickhouse-credentials:org-1:project-1",
    );
    expect(
      clickHouseSecretEncryptionContext("org-1", project, "clickhouse-credentials:org-1:project-1"),
    ).toBe("clickhouse-credentials:org-1:project-1");
  });

  it("accepts a migrated secret's environment context only for the project it became", () => {
    // Migration 0073: the row keeps its old environment-bound context, and
    // legacy_environment_binding names the project that environment became.
    const stored = "clickhouse-credentials:org-1:env-1";
    const context = clickHouseSecretEncryptionContext("org-1", migrated, stored);
    expect(context).toBe(stored);
    expect(cloudKmsEncryptionContext(context, 1)).toEqual({
      Application: "hypequery-cloud",
      ContextHash: "0fcb6d5e171334d329aeb5e4007f003442b49eda9610211c056afc264a15e7ad",
    });
    // The project's own context still works after a rotation re-encrypts it.
    expect(
      clickHouseSecretEncryptionContext(
        "org-1",
        migrated,
        "clickhouse-credentials:org-1:project-1",
      ),
    ).toBe("clickhouse-credentials:org-1:project-1");
    // Another project, without that binding, is refused.
    expect(() =>
      clickHouseSecretEncryptionContext(
        "org-1",
        { projectId: "project-2", legacyBindingId: "env-2" },
        stored,
      ),
    ).toThrow("owner binding");
    expect(() => clickHouseSecretEncryptionContext("org-1", project, stored)).toThrow(
      "owner binding",
    );
  });

  it("refuses a sibling project's secret even in the same organisation", () => {
    expect(() =>
      clickHouseSecretEncryptionContext(
        "org-1",
        { projectId: "project-2", legacyBindingId: null },
        "clickhouse-credentials:org-1:project-1",
      ),
    ).toThrow("owner binding");
  });

  it.each([null, undefined, ""])("refuses a secret without a stored context: %j", (stored) => {
    expect(() => clickHouseSecretEncryptionContext("org-1", migrated, stored)).toThrow(
      "no encryption context",
    );
  });

  it.each([
    "clickhouse-credentials:other-org:env-1",
    "clickhouse-credentials:other-org:project-1",
    "clickhouse-credentials:org-1:other-env",
    "clickhouse-credentials:org-1:",
    "another-purpose:org-1:env-1",
    "another-purpose:org-1:project-1",
  ])("refuses mismatched stored context %s", (stored) => {
    expect(() => clickHouseSecretEncryptionContext("org-1", migrated, stored)).toThrow(
      "owner binding",
    );
  });

  it("refuses an incomplete binding", () => {
    expect(() => clickHouseSecretId("")).toThrow("incomplete");
    expect(() => newClickHouseSecretEncryptionContext("", "p")).toThrow("incomplete");
    expect(() => newClickHouseSecretEncryptionContext("org-1", "")).toThrow("incomplete");
    expect(() =>
      clickHouseSecretEncryptionContext(
        "org-1",
        { projectId: "", legacyBindingId: "env-1" },
        "clickhouse-credentials:org-1:env-1",
      ),
    ).toThrow("incomplete");
  });
});
