import { describe, expect, it } from "vitest";
import { canAccessDeploymentTarget } from "./policy";

describe("deployment target policy", () => {
  it.each(["owner", "admin", "member"])("allows %s to submit and activate", (role) => {
    expect(canAccessDeploymentTarget(role, "submit")).toBe(true);
    expect(canAccessDeploymentTarget(role, "activate")).toBe(true);
  });

  it("lets analysts inspect state but not mutate it", () => {
    expect(canAccessDeploymentTarget("analyst", "read-current-activation")).toBe(true);
    expect(canAccessDeploymentTarget("analyst", "read-activation-history")).toBe(true);
    expect(canAccessDeploymentTarget("analyst", "submit")).toBe(false);
    expect(canAccessDeploymentTarget("analyst", "activate")).toBe(false);
  });
});
