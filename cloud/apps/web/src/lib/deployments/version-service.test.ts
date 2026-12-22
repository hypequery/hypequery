import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getPublishedVersion: vi.fn(),
  listPublishedVersions: vi.fn(),
  readPublishedDeploymentContract: vi.fn(),
  activate: vi.fn(),
}));

vi.mock("./versions", () => ({
  parseVersionLabel: (label: string) =>
    /^v([1-9][0-9]*)$/.test(label) ? Number(label.slice(1)) : null,
  getPublishedVersion: mocks.getPublishedVersion,
  listPublishedVersions: mocks.listPublishedVersions,
}));
vi.mock("@/lib/control-plane/active-contract", () => ({
  readPublishedDeploymentContract: mocks.readPublishedDeploymentContract,
}));
vi.mock("@/lib/control-plane/postgres", () => ({
  postgresDeploymentActivationRegistry: { activate: mocks.activate },
}));
vi.mock("@/lib/control-plane/version-activation", () => ({
  withVersionActivation: (_context: unknown, run: () => unknown) => run(),
}));

import type { ProvisionedDeploymentTarget } from "@/lib/projects/provisioning";
import {
  type ProjectVersion,
  findProjectVersion,
  readProjectVersion,
  rollbackProjectVersion,
} from "./version-service";

const target: ProvisionedDeploymentTarget = {
  project: {
    id: "project-id",
    name: "Analytics",
    slug: "analytics",
    protocolName: "acme:analytics",
    endpointSlug: "acme-analytics",
    currentRevision: "b".repeat(64),
  },
  target: { project: "acme:analytics", environment: "production" },
};
const version = {
  number: 3,
  releaseIdentity: "c".repeat(64),
  firstActivationRevision: "d".repeat(64),
} as ProjectVersion;

describe("project versions", () => {
  beforeEach(() => vi.clearAllMocks());

  it("finds a version by its label within the project's target", async () => {
    mocks.getPublishedVersion.mockResolvedValue(version);

    await expect(findProjectVersion(target, "v3")).resolves.toBe(version);
    expect(mocks.getPublishedVersion).toHaveBeenCalledWith("project-id", 3);
  });

  it("treats a malformed label as no version, without a lookup", async () => {
    await expect(findProjectVersion(target, "latest")).resolves.toBeUndefined();
    expect(mocks.getPublishedVersion).not.toHaveBeenCalled();
  });

  it("reports a version whose contract snapshot is missing as unavailable", async () => {
    mocks.getPublishedVersion.mockResolvedValue(version);
    mocks.readPublishedDeploymentContract.mockResolvedValue(undefined);

    await expect(readProjectVersion(target, "v3")).resolves.toEqual({ status: "unavailable" });
  });

  it("rolls back against the revision the caller saw as live", async () => {
    mocks.activate.mockResolvedValue({ status: "activated", activation: { revision: "e" } });

    await expect(
      rollbackProjectVersion({
        target,
        userId: "user-id",
        version,
        expectedRevision: "b".repeat(64),
      }),
    ).resolves.toEqual({ status: "activated", activation: { revision: "e" }, version });
    expect(mocks.activate).toHaveBeenCalledWith({
      target: target.target,
      releaseIdentity: version.releaseIdentity,
      expectedRevision: "b".repeat(64),
    });
  });

  it("returns the current activation when Production moved", async () => {
    mocks.activate.mockResolvedValue({ status: "conflict", current: null });

    await expect(
      rollbackProjectVersion({
        target,
        userId: "user-id",
        version,
        expectedRevision: "b".repeat(64),
      }),
    ).resolves.toEqual({ status: "conflict", current: null });
  });
});
