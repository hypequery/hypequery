import { describe, expect, it, vi } from "vitest";
import type {
  DeploymentActivationRecord,
  DeploymentActivationRegistry,
} from "@hypequery/deployment";
import { activateAcceptedRelease } from "./auto-activation";

const target = { project: "acme:analytics", environment: "production" };
const releaseIdentity = "a".repeat(64);

function record(revision: string, release: string): DeploymentActivationRecord {
  return {
    kind: "hypequery-deployment-activation",
    version: 1,
    revision,
    target,
    releaseIdentity: release,
    previousRevision: null,
    previousReleaseIdentity: null,
    activatedAt: "2026-08-01T00:00:00.000Z",
  };
}

function registry(overrides: Partial<DeploymentActivationRegistry>): DeploymentActivationRegistry {
  return {
    current: vi.fn().mockResolvedValue(undefined),
    activate: vi.fn().mockResolvedValue({
      status: "activated",
      activation: record("b".repeat(64), releaseIdentity),
    }),
    history: vi.fn().mockResolvedValue([]),
    historyPage: vi.fn().mockResolvedValue({ activations: [], nextBefore: null }),
    ...overrides,
  };
}

describe("activateAcceptedRelease", () => {
  it("activates against the current revision", async () => {
    const current = record("c".repeat(64), "d".repeat(64));
    const activations = registry({
      current: vi.fn().mockResolvedValue(current),
    });
    await activateAcceptedRelease(activations, target, releaseIdentity);
    expect(activations.activate).toHaveBeenCalledWith({
      target,
      releaseIdentity,
      expectedRevision: current.revision,
    });
  });

  it("expects no revision on a fresh project", async () => {
    const activations = registry({});
    await activateAcceptedRelease(activations, target, releaseIdentity);
    expect(activations.activate).toHaveBeenCalledWith({
      target,
      releaseIdentity,
      expectedRevision: null,
    });
  });

  it("does nothing when the release is already current", async () => {
    const activations = registry({
      current: vi.fn().mockResolvedValue(record("c".repeat(64), releaseIdentity)),
    });
    await activateAcceptedRelease(activations, target, releaseIdentity);
    expect(activations.activate).not.toHaveBeenCalled();
  });

  it("retries after losing a race to a concurrent activation", async () => {
    const raced = record("c".repeat(64), "d".repeat(64));
    const activations = registry({
      activate: vi
        .fn()
        .mockResolvedValueOnce({ status: "conflict", current: raced })
        .mockResolvedValueOnce({
          status: "activated",
          activation: record("e".repeat(64), releaseIdentity),
        }),
    });
    await activateAcceptedRelease(activations, target, releaseIdentity);
    expect(activations.activate).toHaveBeenCalledTimes(2);
  });

  it("fails after exhausting conflicted attempts", async () => {
    const activations = registry({
      activate: vi.fn().mockResolvedValue({ status: "conflict", current: null }),
    });
    await expect(activateAcceptedRelease(activations, target, releaseIdentity)).rejects.toThrow(
      /concurrent activations/,
    );
    expect(activations.activate).toHaveBeenCalledTimes(3);
  });

  it("does not retry when a current CLI pinned the activation revision", async () => {
    const activations = registry({
      activate: vi.fn().mockResolvedValue({
        status: "conflict",
        current: record("c".repeat(64), "d".repeat(64)),
      }),
    });

    await expect(
      activateAcceptedRelease(activations, target, releaseIdentity, "e".repeat(64)),
    ).rejects.toMatchObject({ code: "HQ_INTAKE_CONFLICT" });
    expect(activations.activate).toHaveBeenCalledOnce();
  });
});
