// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ProtocolDeploymentContract } from "@hypequery/protocol";
import { TooltipProvider } from "@/components/ui/tooltip";
import { EMPTY_CONTRACT } from "@/lib/semantic-draft/tools/tools";
import { ChangeSetCard } from "./change-set-card";
import type { DraftWorkingCopy } from "../use-draft-working-copy";

const measure = (name: string) => ({
  name,
  aggregation: "sum",
  field: "amount",
  filters: [],
  label: name,
  description: name,
});
const contract = (measures: string[]) =>
  ({
    ...EMPTY_CONTRACT,
    datasets: [
      {
        name: "orders",
        source: "orders",
        dimensions: [],
        measures: measures.map(measure),
        filters: [],
        relationships: [],
      },
    ],
  }) as unknown as ProtocolDeploymentContract;

const model = (draft: ProtocolDeploymentContract) =>
  ({
    state: { deploymentDraftId: "d", draft, revision: 3, gates: [] },
    readOnly: false,
    busy: false,
    checking: false,
    reload: vi.fn(),
    setState: vi.fn(),
  }) as unknown as DraftWorkingCopy;

afterEach(cleanup);

describe("change set awaiting approval", () => {
  it("applies the rows left ticked and names the rest as rejected", async () => {
    const onDecide = vi.fn(async () => true);
    render(
      <TooltipProvider>
        <ChangeSetCard
          changes={{
            before: contract(["revenue"]),
            after: contract(["revenue", "refunds", "tax"]),
            status: "pending",
          }}
          model={model(contract(["revenue"]))}
          onDecide={onDecide}
        />
      </TooltipProvider>,
    );
    expect(screen.getByText("Waiting for your approval")).toBeTruthy();
    await userEvent.click(screen.getByRole("checkbox", { name: "Include measure tax" }));
    await userEvent.click(screen.getByRole("button", { name: /Apply 1 of 2/ }));
    expect(onDecide).toHaveBeenCalledWith({ action: "apply", reject: ["orders\nmeasure\ntax"] });
    await userEvent.click(screen.getByRole("button", { name: "Reject" }));
    expect(onDecide).toHaveBeenLastCalledWith({ action: "reject" });
  });

  it("undoes an approved change back to the draft as it was, not to an unapproved proposal", async () => {
    const saved: { contract: ProtocolDeploymentContract }[] = [];
    const fetch = vi.spyOn(globalThis, "fetch").mockImplementation(async (_url, init) => {
      saved.push(JSON.parse(init!.body as string));
      return Response.json({
        draft: { contract: contract(["revenue"]), revision: 4, draftIdentity: "x", gates: [] },
      });
    });
    // `before` holds an earlier proposal (tax) that was never applied.
    render(
      <TooltipProvider>
        <ChangeSetCard
          changes={{
            before: contract(["revenue", "tax"]),
            after: contract(["revenue", "tax", "refunds"]),
            status: "applied",
            undoTo: contract(["revenue"]),
          }}
          model={model(contract(["revenue", "refunds"]))}
        />
      </TooltipProvider>,
    );
    await userEvent.click(screen.getByRole("button", { name: "Undo this change to refunds" }));
    expect(saved[0]!.contract.datasets[0]!.measures.map((measure) => measure.name)).toEqual([
      "revenue",
    ]);
    fetch.mockRestore();
  });

  it("shows applied changes with undo, and a rejected set without actions", () => {
    const { rerender } = render(
      <TooltipProvider>
        <ChangeSetCard
          changes={{
            before: contract(["revenue"]),
            after: contract(["revenue", "refunds"]),
            status: "applied",
            auto: true,
          }}
          model={model(contract(["revenue", "refunds"]))}
        />
      </TooltipProvider>,
    );
    expect(screen.getByRole("button", { name: "Undo this change to refunds" })).toBeTruthy();
    expect(screen.getByText(/Auto-applied/)).toBeTruthy();
    rerender(
      <TooltipProvider>
        <ChangeSetCard
          changes={{
            before: contract(["revenue"]),
            after: contract(["revenue", "refunds"]),
            status: "rejected",
          }}
          model={model(contract(["revenue"]))}
        />
      </TooltipProvider>,
    );
    expect(screen.getByText("Rejected · 1 change")).toBeTruthy();
    expect(screen.queryByRole("button")).toBeNull();
  });
});
