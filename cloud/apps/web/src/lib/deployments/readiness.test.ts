import { expect, it } from "vitest";
import {
  DEPLOYMENT_OPERATION_STALE_AFTER_MS,
  deploymentOperationState,
} from "../control-plane/deployment-operation-status";
import { deploymentReadiness } from "./readiness";
const NOW = Date.parse("2026-11-18T12:00:00Z");
const base = {
  stored: false,
  activeReleaseIdentity: null,
  connectionConfigured: false,
  executorConfigured: false,
  operation: null,
  now: NOW,
};
const row = (status: "uploading" | "validating" | "activating" | "live" | "failed", ageMs = 0) => ({
  releaseIdentity: "a".repeat(64),
  status,
  errorMessage: status === "failed" ? "New upload failed" : null,
  updatedAt: new Date(NOW - ageMs),
});
it("distinguishes waiting, uploading, stored and failed from active publication", () => {
  expect(deploymentReadiness(base).status).toBe("waiting");
  expect(deploymentReadiness({ ...base, operation: row("uploading") }).status).toBe("publishing");
  expect(deploymentReadiness({ ...base, stored: true }).status).toBe("stored");
  expect(deploymentReadiness({ ...base, stored: true, operation: row("live") }).deployed).toBe(
    false,
  );
});
it("keeps the current publication usable after a later deployment attempt fails", () => {
  const result = deploymentReadiness({
    ...base,
    activeReleaseIdentity: "previous-live",
    connectionConfigured: true,
    executorConfigured: true,
    operation: row("failed"),
  });
  expect(result.status).toBe("published");
  expect(result.deployed).toBe(true);
  expect(result.queryVerified).toBe(false);
});
it("reads an abandoned in-progress operation as failed instead of publishing forever", () => {
  const result = deploymentReadiness({
    ...base,
    stored: true,
    operation: row("validating", DEPLOYMENT_OPERATION_STALE_AFTER_MS + 1),
  });
  expect(result.status).toBe("failed");
  expect(result.operation).toMatchObject({
    status: "failed",
    errorMessage: expect.stringContaining("stopped"),
  });
  expect(deploymentReadiness({ ...base, operation: row("activating", 60_000) }).status).toBe(
    "publishing",
  );
});
it("calls an operation live only while its release is the current one", () => {
  const live = row("live");
  expect(
    deploymentOperationState(live, { currentReleaseIdentity: live.releaseIdentity }).status,
  ).toBe("live");
  expect(deploymentOperationState(live, { currentReleaseIdentity: "b".repeat(64) }).status).toBe(
    "superseded",
  );
  expect(deploymentOperationState(live, { currentReleaseIdentity: null }).status).toBe(
    "superseded",
  );
});
