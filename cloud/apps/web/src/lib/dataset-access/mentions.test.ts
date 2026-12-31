import { describe, expect, it } from "vitest";
import { mentionsClosedData, summaryMentions } from "./mentions";

const known = {
  open: new Set(["orders", "visits"]),
  closed: new Set(["payroll"]),
  closedJoins: new Set(["pay"]),
};
const says = (content: unknown) => mentionsClosedData(content, known);
const call = (dataset: string, id = "t1") => ({
  role: "assistant",
  content: [{ type: "tool_use", id, name: "run_query", input: { dataset } }],
});
const result = (content: string, id = "t1") => ({
  role: "user",
  content: [{ type: "tool_result", tool_use_id: id, content }],
});

describe("whether stored chat content came from closed data", () => {
  it("finds a query on a closed dataset, and lets one on an open dataset through", () => {
    expect(says([call("payroll"), result('{"rows":[{"total":9}]}')])).toBe(true);
    expect(says([call("orders"), result('{"rows":[{"total":9}]}')])).toBe(false);
  });

  it("finds a closed dataset's fields through a join, and in the model a tool returned", () => {
    expect(says({ dataset: "orders", query: { dimensions: ["pay.region"] } })).toBe(true);
    expect(says([result('{"datasets":[{"name":"orders"},{"name":"payroll"}]}')])).toBe(true);
    expect(says([result('{"datasets":[{"name":"orders"}]}')])).toBe(false);
  });

  it("treats a name nobody publishes as closed, since it may be an older one", () => {
    expect(says([call("payroll_old"), result('{"rows":[]}')])).toBe(true);
  });

  it("says nothing about a name the member only guessed", () => {
    for (const name of ["payroll", "made_up"])
      expect(says([call(name), result(`There is no dataset named "${name}".`)]), name).toBe(false);
    expect(says([{ role: "user", content: "show me payroll" }])).toBe(false);
  });

  it("checks a summary of dropped messages by whole words", () => {
    expect(summaryMentions("Looked at Payroll by region.", known.closed)).toBe(true);
    expect(summaryMentions("Looked at payrolls_x.", known.closed)).toBe(false);
  });
});
