// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { DraftOnboardingIssues } from "./onboarding-issues";
import type { DraftWorkingCopy } from "@/components/semantic-draft/use-draft-working-copy";

afterEach(cleanup);
const candidate = (id: string, decision?: unknown) => ({
  id,
  child: { table: "orders", column: "customer_id" },
  parent: { table: "customers", column: "id" },
  outcome: "proposed",
  reason: "Bounded measured overlap",
  containment: 0.9,
  ...(decision ? { decision } : {}),
});
const model = (candidates: unknown[], issues: unknown[] = []) =>
  ({
    state: {
      deploymentDraftId: "draft",
      revision: 1,
      onboardingIssues: issues,
      schema: { joinCandidates: { candidates } },
    },
    busy: false,
    readOnly: false,
    reload: async () => {},
    setBusy: () => {},
  }) as unknown as DraftWorkingCopy;

describe("decisions before publishing", () => {
  it("asks each suggested join in turn and never a status or Core gap", () => {
    render(
      <DraftOnboardingIssues
        model={model(
          [candidate("a"), candidate("b"), candidate("c", { kind: "accepted" })],
          [
            { id: "statuses:orders:status", table: "orders", kind: "statuses" },
            { id: "versioned:customers", table: "customers", kind: "versioned" },
          ],
        )}
      />,
    );
    expect(screen.getByText("Join orders to customers?")).toBeTruthy();
    expect(screen.getByText("1 of 2")).toBeTruthy();
    expect(screen.queryByText(/statuses/)).toBeNull();
  });
  it("shows nothing when no join is waiting", () => {
    const { container } = render(<DraftOnboardingIssues model={model([])} />);
    expect(container.textContent).toBe("");
  });
});
