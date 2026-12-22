import { describe, expect, it } from "vitest";
import {
  CLOUD_EXECUTOR_FEATURES,
  cloudExecutorCapabilities,
  validateCloudExecutorCapabilities,
} from "./capabilities.js";
import { CloudExecutionContractError } from "./errors.js";

describe("Executor capabilities", () => {
  it("round-trips this build's record", () => {
    expect(validateCloudExecutorCapabilities(cloudExecutorCapabilities())).toEqual({
      kind: "hypequery-cloud-executor-capabilities",
      version: 1,
      features: [...CLOUD_EXECUTOR_FEATURES],
    });
  });

  it("keeps known features and drops unknown ones and duplicates", () => {
    const record = validateCloudExecutorCapabilities({
      kind: "hypequery-cloud-executor-capabilities",
      version: 1,
      features: ["relationship-measures", "time-travel", 7, "relationship-measures"],
      extra: true,
    });
    expect(record.features).toEqual(["relationship-measures"]);
  });

  it("accepts an executor with no optional features", () => {
    const record = validateCloudExecutorCapabilities({
      kind: "hypequery-cloud-executor-capabilities",
      version: 1,
      features: [],
    });
    expect(record.features).toEqual([]);
  });

  it("refuses another kind, version or shape", () => {
    for (const input of [
      null,
      [],
      { kind: "other", version: 1, features: [] },
      { kind: "hypequery-cloud-executor-capabilities", version: 2, features: [] },
      { kind: "hypequery-cloud-executor-capabilities", version: 1, features: "all" },
    ]) {
      expect(() => validateCloudExecutorCapabilities(input)).toThrow(CloudExecutionContractError);
    }
  });
});
