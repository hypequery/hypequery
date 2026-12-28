// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import type { ProtocolDeploymentContract } from "@hypequery/protocol";
import { DatasetContents } from "./dataset-contents";
import { orders } from "@/components/datasets/model-table.fixtures";

afterEach(cleanup);
type Dataset = ProtocolDeploymentContract["datasets"][number];

describe("reviewing a new dataset", () => {
  it("lists every measure with its definition and status, and every dimension", () => {
    const dataset = orders as unknown as Dataset;
    const [first, second] = dataset.measures;
    render(
      <DatasetContents
        dataset={dataset}
        held={[
          {
            dataset: String(dataset.name),
            measure: String(first!.name),
            reasons: ["M1: This check exceeds the verification read limits. Confirm it."],
            issueIds: [],
            needsConfirmation: ["M1"],
            confirmable: true,
          },
          ...(second
            ? [
                {
                  dataset: String(dataset.name),
                  measure: String(second.name),
                  reasons: ["Raw totals count old versions."],
                  issueIds: [],
                  needsConfirmation: [],
                  confirmable: false,
                },
              ]
            : []),
        ]}
      />,
    );
    const measures = within(screen.getByRole("region", { name: "Measures" }));
    expect(measures.getAllByRole("row")).toHaveLength(dataset.measures.length + 1);
    expect(measures.getByText("Unverified")).toBeTruthy();
    expect(measures.getByText(/Too much data to check/)).toBeTruthy();
    if (second) expect(measures.getByText("Held")).toBeTruthy();
    const dimensions = within(screen.getByRole("region", { name: "Dimensions" }));
    expect(dimensions.getAllByRole("row")).toHaveLength(dataset.dimensions.length + 1);
  });

  it("says what each measure computes, and adds no status column when all are ready", () => {
    const dataset = orders as unknown as Dataset;
    render(<DatasetContents dataset={dataset} held={[]} />);
    const measures = within(screen.getByRole("region", { name: "Measures" }));
    expect(measures.getAllByRole("columnheader").map((cell) => cell.textContent)).toEqual([
      "Measure",
      "Definition",
    ]);
    expect(measures.queryByText("Ready")).toBeNull();
    // e.g. "Sum of amount", not the column alone.
    expect(measures.getAllByText(/ of |: /).length).toBeGreaterThan(0);
  });
});
