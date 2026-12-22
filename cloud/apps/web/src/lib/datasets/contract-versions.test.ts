import {
  validateProtocolDeploymentContract,
  validateProtocolDeploymentContractAtLowestVersion,
  validateProtocolDeploymentContractV3,
} from "@hypequery/protocol";
import { describe, expect, it } from "vitest";
import { CONTRACT_V2_FIXTURE, CONTRACT_V3_FIXTURE } from "./contract-versions.fixtures";

describe("contract version fixtures", () => {
  it("are valid contracts at their own version", () => {
    expect(validateProtocolDeploymentContract(CONTRACT_V2_FIXTURE).version).toBe(2);
    expect(validateProtocolDeploymentContractV3(CONTRACT_V3_FIXTURE).version).toBe(3);
    // Neither is expressible at a lower version than its own (RFC 0015).
    expect(validateProtocolDeploymentContractAtLowestVersion(CONTRACT_V2_FIXTURE).version).toBe(2);
    expect(validateProtocolDeploymentContractAtLowestVersion(CONTRACT_V3_FIXTURE).version).toBe(3);
  });
});
