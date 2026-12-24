// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
vi.mock("next/link", () => ({
  default: ({ children, ...props }: React.ComponentProps<"a">) => <a {...props}>{children}</a>,
}));
import { ConsumerImpactReport } from "./consumer-impact-report";
import type { DraftConsumerImpact } from "@/lib/deployments/impact/draft-impact";
const impact: DraftConsumerImpact = {
  draftId: "draft",
  draftName: "Sales fix",
  model: "saved",
  releaseIdentity: "release",
  publishedRevision: "revision",
  since: "2026-10-11T12:00:00Z",
  until: "2026-10-18T12:00:00Z",
  truncated: true,
  unknownRequests: 2,
  analyzedRequests: 10,
  requests: 4,
  fields: [
    {
      id: "orders:measure:revenue",
      label: "orders.revenue",
      item: "measure",
      change: "modified",
      breaking: false,
      requests: 4,
      callers: 1,
    },
  ],
  callers: [
    {
      actorKind: "credential",
      actorId: "key-id",
      label: "Production key",
      transports: ["rest", "mcp"],
      requests: 4,
      lastSeenAt: "2026-10-17T10:00:00Z",
      fields: ["orders.revenue"],
    },
  ],
};
afterEach(cleanup);
it("shows per-item and caller evidence inside collapsed details", () => {
  render(<ConsumerImpactReport impact={impact} />);
  expect(screen.getByRole("heading", { name: "Who's affected" })).toBeTruthy();
  const details = screen.getByText("View usage details").closest("details")!;
  expect(details.open).toBe(false);
  expect(screen.getByText("Compare results").closest("details")!.open).toBe(false);
  expect(screen.getByText(/4 requests from 1 caller/)).toBeTruthy();
  expect(screen.getByRole("link", { name: "View logs" }).getAttribute("href")).toBe(
    "/logs?draft=draft",
  );
  expect(screen.getByText(/lower bounds/)).toBeTruthy();
  // One table per section; at phone width the other columns read under the first.
  expect(screen.getAllByText("Production key")).toHaveLength(1);
  expect(screen.getAllByRole("table")).toHaveLength(2);
});
it("does not claim a zero-count report proves callers are unaffected", () => {
  render(
    <ConsumerImpactReport
      impact={{
        ...impact,
        fields: [],
        callers: [],
        requests: 0,
        unknownRequests: 0,
        truncated: false,
        model: "working",
      }}
    />,
  );
  expect(screen.getByText(/unsaved working copy/)).toBeTruthy();
  expect(screen.getByText(/No recorded caller matched/)).toBeTruthy();
  expect(screen.getByText(/Added items have no prior Published usage/)).toBeTruthy();
});
