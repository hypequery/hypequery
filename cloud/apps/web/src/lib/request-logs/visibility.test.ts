import { describe, expect, it } from "vitest";
import { canViewRequestLogBodies, requestLogBodyForViewer } from "./visibility";

describe("request body visibility", () => {
  it("grants query detail to Admins and Developers, not Analysts", () => {
    expect(canViewRequestLogBodies("owner")).toBe(true);
    expect(canViewRequestLogBodies("admin")).toBe(true);
    expect(canViewRequestLogBodies("member")).toBe(true);
    expect(canViewRequestLogBodies("analyst")).toBe(false);
    expect(canViewRequestLogBodies("viewer")).toBe(false);
  });

  it("removes the body from data sent to other members", () => {
    const body = { kind: "dataset", dataset: "orders", filters: ["private-value"] };
    expect(requestLogBodyForViewer(body, false)).toBeNull();
    expect(requestLogBodyForViewer(body, true)).toBe(body);
  });
});
