import { PgDialect } from "drizzle-orm/pg-core";
import type { SQL } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  inserted: [] as unknown[],
  updated: [] as unknown[],
  wheres: [] as unknown[],
}));

vi.mock("@/db", () => {
  function chain(result: () => unknown[]) {
    const query: Record<string, unknown> = {};
    for (const method of ["values", "onConflictDoNothing", "set", "returning"]) {
      query[method] = () => query;
    }
    query.where = (condition: unknown) => {
      mocks.wheres.push(condition);
      return query;
    };
    query.then = (resolve: (value: unknown) => unknown) => Promise.resolve(result()).then(resolve);
    return query;
  }
  return {
    db: {
      insert: () => chain(() => mocks.inserted),
      update: () => chain(() => mocks.updated),
    },
  };
});

import {
  beginDeploymentOperation,
  deploymentOperationTransitionAllowed,
  markDeploymentOperationFailed,
} from "./deployment-operations";

const identity = {
  releaseIdentity: "a".repeat(64),
  bundleIdentity: "b".repeat(64),
  projectId: "project-id",
  createdByUserId: "user-id",
  createdByCredentialId: null,
};
const render = (condition: unknown) => new PgDialect().sqlToQuery(condition as SQL);

beforeEach(() => {
  mocks.inserted = [];
  mocks.updated = [];
  mocks.wheres = [];
});

describe("deployment operation lifecycle", () => {
  it("keeps the legal transitions in one table", () => {
    expect(deploymentOperationTransitionAllowed("uploading", "validating")).toBe(true);
    expect(deploymentOperationTransitionAllowed("validating", "activating")).toBe(true);
    expect(deploymentOperationTransitionAllowed("failed", "uploading")).toBe(true);
    expect(deploymentOperationTransitionAllowed("live", "failed")).toBe(false);
    expect(deploymentOperationTransitionAllowed("live", "uploading")).toBe(false);
    expect(deploymentOperationTransitionAllowed("uploading", "activating")).toBe(false);
  });

  it("returns the attempt a new or retried submission owns", async () => {
    mocks.inserted = [{ attempt: 1 }];
    await expect(beginDeploymentOperation(identity)).resolves.toBe(1);
    mocks.inserted = [];
    mocks.updated = [{ attempt: 4 }];
    await expect(beginDeploymentOperation(identity)).resolves.toBe(4);
  });

  it("does not hand a concurrent submission the row another one owns", async () => {
    await expect(beginDeploymentOperation(identity)).resolves.toBeNull();
  });

  it("lets a retry restart an abandoned in-progress row", async () => {
    mocks.updated = [{ attempt: 2 }];
    await beginDeploymentOperation(identity);
    const { sql, params } = render(mocks.wheres[0]);
    expect(sql).toContain('"updated_at" <');
    expect(params).toEqual(
      expect.arrayContaining(["failed", "uploading", "validating", "activating"]),
    );
  });

  it("guards a failure on the attempt the caller began", async () => {
    await markDeploymentOperationFailed(identity.releaseIdentity, { code: "X", message: "x" }, 3);
    const { sql, params } = render(mocks.wheres[0]);
    expect(sql).toContain('"attempt" = $');
    expect(params).toContain(3);
    expect(params).not.toContain("live");
  });
});
