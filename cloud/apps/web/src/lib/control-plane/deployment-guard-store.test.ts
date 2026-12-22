import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ selects: [] as unknown[][] }));

vi.mock("@/db", () => {
  function chain(rows: unknown[]) {
    const query: Record<string, unknown> = {};
    for (const method of ["from", "where", "limit"]) query[method] = () => query;
    query.then = (resolve: (value: unknown) => unknown) => Promise.resolve(rows).then(resolve);
    return query;
  }
  return {
    db: {
      select: () => chain(mocks.selects.shift() ?? []),
      execute: async () => ({ rows: [] }),
    },
  };
});

import { readCurrentDeploymentGuardState } from "./deployment-guard-store";

const releaseA = "a".repeat(64);

beforeEach(() => {
  mocks.selects = [];
});

describe("current deployment guard state", () => {
  it("does not call a release deployed again a restore (deploy A, B, then A)", async () => {
    mocks.selects = [
      [{ currentRevision: "r3" }],
      [{ releaseIdentity: releaseA, action: "publish" }],
      // Would have counted as restored under the old "activated before" rule.
      [{ revision: "r1" }, { revision: "r3" }],
    ];
    await expect(readCurrentDeploymentGuardState("project-id")).resolves.toMatchObject({
      releaseIdentity: releaseA,
      restored: false,
    });
  });

  it("calls a rollback restored", async () => {
    mocks.selects = [
      [{ currentRevision: "r3" }],
      [{ releaseIdentity: releaseA, action: "rollback" }],
    ];
    await expect(readCurrentDeploymentGuardState("project-id")).resolves.toMatchObject({
      restored: true,
    });
  });

  it("falls back to repeat activation for activations recorded before the action column", async () => {
    mocks.selects = [
      [{ currentRevision: "r3" }],
      [{ releaseIdentity: releaseA, action: null }],
      [{ revision: "r1" }, { revision: "r3" }],
    ];
    await expect(readCurrentDeploymentGuardState("project-id")).resolves.toMatchObject({
      restored: true,
    });
  });
});
