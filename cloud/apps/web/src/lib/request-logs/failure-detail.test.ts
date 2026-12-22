import { describe, expect, it } from "vitest";
import { retainedFailureDetail, retainedOrigin } from "./failure-detail";
import { failureExplanation } from "./failure-explanations";

describe("what a request log keeps about a failure", () => {
  it("keeps an input path and refused field names, nothing else", () => {
    expect(
      retainedFailureDetail({ path: "filters[0].field", fields: ["having", "dataset"] }),
    ).toEqual({ path: "filters[0].field", fields: ["having", "dataset"] });
    expect(retainedFailureDetail({ path: "SELECT * FROM t WHERE x = 'y'" })).toBeNull();
    expect(retainedFailureDetail({ fields: ["ok", "not ok; drop"] })).toEqual({ fields: ["ok"] });
    expect(
      retainedFailureDetail({ fields: Array.from({ length: 50 }, (_, i) => `f${i}`) })?.fields,
    ).toHaveLength(20);
    expect(retainedFailureDetail(null)).toBeNull();
    expect(retainedFailureDetail({ secret: "x" } as never)).toBeNull();
  });

  it("keeps a dashboard tile origin only with the app's own ids", () => {
    expect(retainedOrigin({ kind: "dashboard-tile", dashboardId: "d_1", tileId: "t-2" })).toEqual({
      kind: "dashboard-tile",
      dashboardId: "d_1",
      tileId: "t-2",
    });
    expect(retainedOrigin({ kind: "dashboard-tile", dashboardId: "../x", tileId: "t" })).toBeNull();
    expect(retainedOrigin({ kind: "chat", dashboardId: "d", tileId: "t" } as never)).toBeNull();
  });
});

describe("a failure's plain-English explanation", () => {
  it("explains by code first, then by category, and never a success", () => {
    expect(failureExplanation("HQ_EXEC_UNKNOWN_COLUMN", "configuration-invalid")?.title).toBe(
      "Column missing in ClickHouse",
    );
    expect(failureExplanation("HQ_SOMETHING_NEW", "executor-failed")?.title).toBe(
      "ClickHouse couldn't run the query",
    );
    expect(failureExplanation(null, "success")).toBeNull();
    expect(failureExplanation(null, null)).toBeNull();
  });
});
