import { describe, expect, it } from "vitest";
import { threadAccessKey } from "./thread-access";

describe("thread access keys", () => {
  it("is the same for the same access, whatever order the minter listed it in", () => {
    expect(
      threadAccessKey("ps-1", [
        { filter: "region", operator: "in", value: ["emea", "apac"] },
        { filter: "account_id", operator: "eq", value: 42 },
      ]),
    ).toBe(
      threadAccessKey("ps-1", [
        { filter: "account_id", operator: "eq", value: 42 },
        { filter: "region", operator: "in", value: ["apac", "emea"] },
      ]),
    );
  });

  it("differs for another permission set, constraint value, operator or a dropped constraint", () => {
    const base = threadAccessKey("ps-1", [{ filter: "account_id", operator: "eq", value: 42 }]);
    for (const other of [
      threadAccessKey("ps-2", [{ filter: "account_id", operator: "eq", value: 42 }]),
      threadAccessKey("ps-1", [{ filter: "account_id", operator: "eq", value: 43 }]),
      // A string and a number are different values to the data plane.
      threadAccessKey("ps-1", [{ filter: "account_id", operator: "eq", value: "42" }]),
      threadAccessKey("ps-1", [{ filter: "account_id", operator: "in", value: [42] }]),
      threadAccessKey("ps-1", []),
    ])
      expect(other).not.toBe(base);
  });

  it("names no constraint value", () => {
    const key = threadAccessKey("ps-1", [{ filter: "email", operator: "eq", value: "a@b.co" }]);
    expect(key).not.toContain("a@b.co");
    expect(key).toMatch(/^[A-Za-z0-9_-]{43}$/);
  });
});
