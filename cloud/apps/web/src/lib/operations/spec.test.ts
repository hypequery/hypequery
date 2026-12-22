import { describe, expect, it, vi } from "vitest";

// Handlers never run here; only their definitions are read.
vi.mock("@/lib/control-plane/active-contract", () => ({}));
vi.mock("@/lib/projects/project-target", () => ({}));

import { OPERATIONS } from "./registry";
import { operationsSpec } from "./spec";

describe("operations-v1.json", () => {
  it("matches the committed spec (update with vitest -u and review the diff)", async () => {
    await expect(`${JSON.stringify(operationsSpec(), null, 2)}\n`).toMatchFileSnapshot(
      "../../../../../../specs/cloud-api/operations-v1.json",
    );
  });

  it("declares the plan error on every operation a plan can leave out", () => {
    const { operations } = operationsSpec();
    const declared = operations
      .filter(({ errors }) => errors.includes("PLAN_FEATURE_REQUIRED"))
      .map(({ name }) => name);
    expect(declared).toEqual(
      OPERATIONS.filter(({ entitlement }) => entitlement).map(({ name }) => name),
    );
    expect(declared).toContain("audit.list");
  });

  it("never gates a change behind a view capability", () => {
    // Reads that are POSTs only because they reach ClickHouse: the saved
    // connection's read-only probes, with nothing written.
    const readOnlyPosts = new Set(["connections.test"]);
    const mis = OPERATIONS.filter(
      (operation) =>
        (operation.destructive || operation.http.method !== "GET") &&
        !readOnlyPosts.has(operation.name) &&
        operation.capability.endsWith(":view"),
    ).map((operation) => `${operation.name} (${operation.capability})`);
    expect(mis).toEqual([]);
  });

  it("gives every operation a unique name and route", () => {
    const names = new Set(OPERATIONS.map((operation) => operation.name));
    const routes = new Set(OPERATIONS.map(({ http }) => `${http.method} ${http.path}`));
    expect(names.size).toBe(OPERATIONS.length);
    expect(routes.size).toBe(OPERATIONS.length);
  });
});
