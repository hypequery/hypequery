// @vitest-environment jsdom
import type { ProtocolDeploymentDataset } from "@hypequery/protocol";
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { orders } from "@/components/datasets/model-table.fixtures";
import { CurrentRowsBadge } from "./current-rows-badge";
import { DataModelTable } from "./data-model-table";

afterEach(cleanup);

const REPLACING =
  "comment_topics keeps every version of each record. This dataset reads only the latest version, so later corrections replace earlier ones.";

const topics = {
  ...orders,
  name: "topics",
  source: "comment_topics",
  rowResolution: { kind: "final", engine: "replacing" },
} as unknown as ProtocolDeploymentDataset;

describe("CurrentRowsBadge", () => {
  it("is focusable, described for screen readers, and explains itself on focus", async () => {
    render(<CurrentRowsBadge dataset={topics} />);
    const badge = screen.getByText("Latest version of each row");
    expect(badge.tabIndex).toBe(0);
    const description = document.getElementById(badge.getAttribute("aria-describedby") ?? "");
    expect(description?.textContent).toBe(REPLACING);
    await userEvent.setup().tab();
    expect(document.activeElement).toBe(badge);
    expect((await screen.findByRole("tooltip")).textContent).toBe(REPLACING);
  });

  it("renders nothing for a dataset that reads every row", () => {
    const { container } = render(<CurrentRowsBadge dataset={orders} />);
    expect(container.innerHTML).toBe("");
  });
});

describe("Data Model current rows badge", () => {
  it("marks the dataset on its page only, not in the sidebar", async () => {
    render(
      <DataModelTable datasets={[topics, orders]} versionLabel="Production" codeManaged={false} />,
    );
    const sidebar = () => screen.getByRole("complementary", { name: "Data model sidebar" });
    expect(sidebar().querySelectorAll('[data-slot="current-rows-badge"]')).toHaveLength(0);
    // Nor on the datasets' own rows, open or closed.
    await userEvent.click(screen.getByRole("button", { name: /^orders/ }));
    expect(screen.getByRole("button", { name: /^topics/ }).getAttribute("aria-expanded")).toBe(
      "true",
    );
    expect(sidebar().querySelectorAll('[data-slot="current-rows-badge"]')).toHaveLength(0);
    // The dataset page (topics is open) has the focusable badge.
    const page = [...document.querySelectorAll('[data-slot="current-rows-badge"]')];
    expect(page).toHaveLength(1);
    expect(page[0]?.getAttribute("tabindex")).toBe("0");
  });
});
