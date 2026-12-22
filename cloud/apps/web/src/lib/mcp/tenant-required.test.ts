import { describe, expect, it } from "vitest";
import { tenantRequiredMessage } from "./tenant-required";

describe("tenantRequiredMessage", () => {
  it("names the remedy for keys, OAuth connections and anyone else", () => {
    expect(tenantRequiredMessage("header")).toContain("x-hypequery-tenant-id");
    expect(tenantRequiredMessage("consent")).toContain("Reconnect the MCP client");
    expect(tenantRequiredMessage(undefined)).toContain("has no customer");
  });
});
