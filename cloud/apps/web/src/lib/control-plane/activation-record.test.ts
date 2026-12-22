import { validateDeploymentActivationRecord } from "@hypequery/deployment";
import { describe, expect, it } from "vitest";
import { prepareCloudDeploymentActivation } from "./activation-record";

describe("the app's deployment activation records", () => {
  it("conforms to the Core activation identity contract", () => {
    const record = prepareCloudDeploymentActivation({
      target: { project: "acme:analytics", environment: "production" },
      releaseIdentity: "a".repeat(64),
      previousRevision: null,
      previousReleaseIdentity: null,
      activatedAt: "2026-07-22T12:00:00.000Z",
    });

    expect(validateDeploymentActivationRecord(record)).toEqual(record);
  });

  it("binds the revision to its predecessor", () => {
    const base = {
      target: { project: "acme:analytics", environment: "production" },
      releaseIdentity: "b".repeat(64),
      previousReleaseIdentity: "a".repeat(64),
      activatedAt: "2026-07-22T12:00:00.000Z",
    } as const;
    const first = prepareCloudDeploymentActivation({ ...base, previousRevision: "1".repeat(64) });
    const second = prepareCloudDeploymentActivation({ ...base, previousRevision: "2".repeat(64) });

    expect(first.revision).not.toBe(second.revision);
  });
});
