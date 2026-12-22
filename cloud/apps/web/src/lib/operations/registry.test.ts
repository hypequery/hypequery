import { describe, expect, it, vi } from "vitest";

// The registry imports every operation; stub what would reach a database.
vi.mock("@/lib/projects/project-target", () => ({}));
vi.mock("@/lib/control-plane/active-contract", () => ({}));
vi.mock("@/lib/endpoints/hosted-endpoints", () => ({}));

import type { OperationDefinition } from "./define";
import { findOperation } from "./registry";

const operation = (name: string, path: string) =>
  ({ name, http: { method: "GET", path } }) as unknown as OperationDefinition;

describe("findOperation", () => {
  it("prefers a literal segment over a parameter, whatever the order", () => {
    const byVersion = operation("releases.get", "/projects/{project}/releases/{version}");
    const live = operation("releases.status", "/projects/{project}/releases/live");

    for (const operations of [
      [byVersion, live],
      [live, byVersion],
    ]) {
      expect(
        findOperation("GET", ["projects", "a", "releases", "live"], operations)?.operation.name,
      ).toBe("releases.status");
      expect(findOperation("GET", ["projects", "a", "releases", "v3"], operations)?.params).toEqual(
        { project: "a", version: "v3" },
      );
    }
  });
});
