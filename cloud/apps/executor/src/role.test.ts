import { describe, expect, it } from "vitest";
import { executorRole } from "./role.js";

describe("executorRole", () => {
  it("defaults to the execution service", () => {
    expect(executorRole({})).toBe("execute");
    expect(executorRole({ HYPEQUERY_EXECUTOR_ROLE: " " })).toBe("execute");
    expect(executorRole({ HYPEQUERY_EXECUTOR_ROLE: "execute" })).toBe("execute");
  });

  it("selects the ingest worker", () => {
    expect(executorRole({ HYPEQUERY_EXECUTOR_ROLE: "ingest" })).toBe("ingest");
  });

  it("refuses anything else", () => {
    expect(() => executorRole({ HYPEQUERY_EXECUTOR_ROLE: "Ingest" })).toThrow(/invalid/);
  });
});
