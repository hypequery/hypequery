// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import type { ChartSpec } from "../../protocol";
import { AnswerChart } from "./answer-chart";

afterEach(cleanup);

const usd = { kind: "currency", currency: "USD" } as const;
const kpi: ChartSpec = { type: "kpi", y: ["revenue"], format: usd, labels: { revenue: "Revenue" } };
const rows = [{ revenue: 19_800_000, orders: 214_912 }];

describe("KPIs", () => {
  it("read in full and named by default, as answer cards show them", () => {
    const { container } = render(<AnswerChart spec={kpi} rows={rows} title="Revenue" />);
    const value = container.querySelector("[data-slot=answer-kpis] > div > div")!;
    expect(value.textContent).toBe("$19,800,000.00");
    expect(value.getAttribute("title")).toBeNull();
    expect(screen.getByText("Revenue")).toBeTruthy();
  });

  it("read compact in a tile, with the exact value on hover, and a lone one unnamed", () => {
    const { container } = render(<AnswerChart spec={kpi} rows={rows} title="Revenue" compact />);
    const value = container.querySelector("[data-slot=answer-kpis] > div > div")!;
    expect(value.getAttribute("title")).toBe("$19,800,000.00");
    expect(value.querySelector("[aria-hidden]")!.textContent).toBe("$19.8M");
    expect(screen.queryByText("Revenue")).toBeNull();
    cleanup();
    render(
      <AnswerChart
        spec={{ type: "kpi", y: ["revenue", "orders"], formats: { revenue: usd } }}
        rows={rows}
        title="Totals"
        compact
      />,
    );
    // Several measures keep their names.
    expect(screen.getByText("revenue")).toBeTruthy();
    expect(screen.getByText("214.9K")).toBeTruthy();
  });
});
