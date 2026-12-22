import { describe, expect, it, vi } from "vitest";

vi.mock("@/db", () => ({ db: {} }));

import { DEPLOYMENT_OPERATION_STALE_AFTER_MS } from "../control-plane/deployment-operation-status";
import { deploymentLiveStatus, type DeploymentLiveStatusInputs } from "./live-status";

const now = Date.parse("2026-11-18T12:00:00Z");
const release = "a".repeat(64);
const other = "b".repeat(64);
const project = { id: "project-id", currentRevision: "rev-1" };
const at = (offsetMs: number) => new Date(now - offsetMs);

const inputs = (
  overrides: Partial<DeploymentLiveStatusInputs> = {},
): DeploymentLiveStatusInputs => ({
  activeReleaseIdentity: release,
  latestOperation: {
    releaseIdentity: release,
    status: "live",
    errorMessage: null,
    updatedAt: at(5_000),
  },
  operations: { count: 1, updatedAt: at(5_000), inProgressUpdatedAt: null },
  releases: { count: 1, createdAt: at(10_000) },
  drafts: { count: 0, updatedAt: null },
  ...overrides,
});

describe("deploymentLiveStatus", () => {
  it("reports the active release and the latest operation's derived state", () => {
    expect(deploymentLiveStatus(project, inputs(), now)).toMatchObject({
      revision: "rev-1",
      activeReleaseIdentity: release,
      latestOperation: { releaseIdentity: release, status: "live" },
      inProgress: false,
    });
    const superseded = deploymentLiveStatus(project, inputs({ activeReleaseIdentity: other }), now);
    expect(superseded.latestOperation?.status).toBe("superseded");
  });

  it("is in progress only while an in-progress row is still being touched", () => {
    const busy = deploymentLiveStatus(
      project,
      inputs({ operations: { count: 1, updatedAt: at(1_000), inProgressUpdatedAt: at(1_000) } }),
      now,
    );
    expect(busy.inProgress).toBe(true);
    const abandoned = deploymentLiveStatus(
      project,
      inputs({
        operations: {
          count: 1,
          updatedAt: at(DEPLOYMENT_OPERATION_STALE_AFTER_MS + 1),
          inProgressUpdatedAt: at(DEPLOYMENT_OPERATION_STALE_AFTER_MS + 1),
        },
      }),
      now,
    );
    expect(abandoned.inProgress).toBe(false);
    expect(abandoned.token).not.toBe(busy.token);
  });

  it("changes the token for every change the live views show, and only then", () => {
    const base = deploymentLiveStatus(project, inputs(), now).token;
    expect(deploymentLiveStatus(project, inputs(), now + 1_000).token).toBe(base);
    const variants = [
      deploymentLiveStatus({ ...project, currentRevision: "rev-2" }, inputs(), now),
      deploymentLiveStatus({ ...project, id: "other-project" }, inputs(), now),
      deploymentLiveStatus(project, inputs({ activeReleaseIdentity: other }), now),
      deploymentLiveStatus(
        project,
        inputs({
          latestOperation: {
            releaseIdentity: other,
            status: "uploading",
            errorMessage: null,
            updatedAt: at(0),
          },
        }),
        now,
      ),
      deploymentLiveStatus(
        project,
        inputs({ operations: { count: 2, updatedAt: at(5_000), inProgressUpdatedAt: null } }),
        now,
      ),
      deploymentLiveStatus(
        project,
        // String timestamps (raw SQL aggregates) read the same as dates.
        inputs({
          operations: { count: 1, updatedAt: at(0).toISOString(), inProgressUpdatedAt: null },
        }),
        now,
      ),
      deploymentLiveStatus(project, inputs({ releases: { count: 2, createdAt: at(0) } }), now),
      deploymentLiveStatus(project, inputs({ drafts: { count: 1, updatedAt: at(0) } }), now),
    ].map((status) => status.token);
    for (const token of variants) expect(token).not.toBe(base);
    expect(new Set(variants).size).toBe(variants.length);
    expect(
      deploymentLiveStatus(
        project,
        inputs({
          operations: { count: 1, updatedAt: at(5_000).toISOString(), inProgressUpdatedAt: null },
        }),
        now,
      ).token,
    ).toBe(base);
  });
});
