import { describe, expect, it } from "vitest";
import * as contract from "@hypequery-app/execution-contract";
import * as engine from "@hypequery/onboard-engine/query-limits";

/**
 * The published onboarding engine can't import the private execution contract,
 * so it carries a copy of the query limits. The engine judges a `readonly = 1`
 * profile and caps its checks with them: they must match what the executor sends.
 */
describe("onboarding engine query limits", () => {
  it("match the execution contract", () => {
    expect(engine.DEFAULT_QUERY_LIMITS).toEqual(contract.DEFAULT_QUERY_LIMITS);
    expect(engine.MIN_RESULT_ROWS_LIMIT).toBe(contract.MIN_RESULT_ROWS_LIMIT);
    expect(engine.READONLY_QUERY_SETTINGS).toEqual(contract.READONLY_QUERY_SETTINGS);
    expect(engine.queryLimitSettings(engine.DEFAULT_QUERY_LIMITS)).toEqual(
      contract.queryLimitSettings(contract.DEFAULT_QUERY_LIMITS),
    );
    for (const level of [0, 1, 2] as const)
      expect(engine.clickHouseSettingsForReadonlyLevel(level, engine.DEFAULT_QUERY_LIMITS)).toEqual(
        contract.clickHouseSettingsForReadonlyLevel(level, contract.DEFAULT_QUERY_LIMITS),
      );
  });
});
