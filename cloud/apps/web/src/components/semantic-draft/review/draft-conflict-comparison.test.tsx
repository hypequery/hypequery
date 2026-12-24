// @vitest-environment jsdom
import { useState } from "react";
import { afterEach, expect, it } from "vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { DraftConflictComparison } from "./draft-conflict-comparison";
import type { DraftMergeChoice, DraftMergeConflict } from "@/lib/semantic-draft/review/merge";
const conflicts: DraftMergeConflict[] = [
  {
    id: "revenue",
    path: ["datasets", "orders", "measures", "revenue", "label"],
    base: { present: true, value: "Sales" },
    draft: { present: true, value: "Net sales" },
    published: { present: true, value: "Gross sales" },
  },
  {
    id: "count",
    path: ["datasets", "orders", "measures", "count"],
    base: { present: true, value: { name: "count", description: "Orders" } },
    draft: { present: true, value: { name: "count", description: "Completed orders" } },
    published: { present: false },
  },
];
function Harness() {
  const [choices, setChoices] = useState<Record<string, DraftMergeChoice>>({});
  return (
    <DraftConflictComparison
      conflicts={conflicts}
      choices={choices}
      disabled={false}
      onChoice={(id, choice) => setChoices((current) => ({ ...current, [id]: choice }))}
    />
  );
}
afterEach(cleanup);
it("preserves explicit choices while navigating conflicts and distinguishes accepting removal", async () => {
  const user = userEvent.setup();
  render(<Harness />);
  expect(screen.getByRole("status").textContent).toBe("2 conflicts to resolve");
  await user.click(screen.getByRole("radio", { name: "Keep draft" }));
  expect(screen.getByRole("status").textContent).toBe("1 conflict to resolve");
  const nav = screen.getByRole("navigation", { name: "Conflicts" });
  await user.click(within(nav).getByRole("button", { name: /orders.count/ }));
  expect(screen.getByText("Completed orders")).toBeTruthy();
  await user.click(screen.getByRole("radio", { name: "Accept removal from Production" }));
  expect(screen.getByRole("status").textContent).toBe("All conflicts resolved");
  await user.click(within(nav).getByRole("button", { name: /orders.revenue/ }));
  expect((screen.getByRole("radio", { name: "Keep draft" }) as HTMLInputElement).checked).toBe(
    true,
  );
  expect((screen.getByRole("radio", { name: "Use Production" }) as HTMLInputElement).checked).toBe(
    false,
  );
});
