// @vitest-environment jsdom
import { afterEach, beforeAll, expect, it, vi } from "vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock("next/link", () => ({
  default: ({ children, ...props }: React.ComponentProps<"a">) => <a {...props}>{children}</a>,
}));
vi.mock("./repeat-deployment-toast", () => ({ RepeatDeploymentToast: () => null }));
vi.mock("./use-deployment-status-refresh", () => ({ useDeploymentStatusRefresh: () => {} }));
import { DeploymentOverview } from "./deployment-overview";
import type { DeploymentOverview as Overview } from "@/lib/deployments/overview";

beforeAll(() => {
  HTMLElement.prototype.hasPointerCapture = () => false;
  HTMLElement.prototype.scrollIntoView = () => {};
});
afterEach(cleanup);

const id = (c: string) => c.repeat(64);
const release = (identity: string, extra: Partial<Overview["releases"][number]> = {}) => ({
  releaseIdentity: identity,
  version: null,
  bundleIdentity: identity,
  createdAt: "2026-10-19T11:51:00.000Z",
  source: "chat" as const,
  datasetNames: ["orders", "customers"],
  wasActive: false,
  hasRelease: true,
  operationStatus: null,
  operationError: null,
  operationAttempt: null,
  operationUpdatedAt: null,
  ...extra,
});
const overview = {
  target: { project: "analytics", environment: "production" },
  current: { releaseIdentity: id("b"), revision: id("r"), activatedAt: "2026-10-19T12:00:00.000Z" },
  releases: [
    release(id("b"), {
      version: { number: 2, label: "v2", draftName: "add-channel" },
      wasActive: true,
    }),
    release(id("a"), {
      version: { number: 1, label: "v1", draftName: "initial-model" },
      wasActive: true,
    }),
    release(id("c"), { source: "code" }),
  ],
  activations: [],
  hasOlderActivations: false,
} as unknown as Overview;

it("names releases by short hash and draft, marks Live and offers one Make live action", async () => {
  render(<DeploymentOverview initialOverview={overview} canManage />);
  const rows = screen.getAllByRole("row").slice(1);
  expect(within(rows[0]!).getByText("bbbbbbbb")).toBeTruthy();
  expect(within(rows[0]!).getByText("add-channel")).toBeTruthy();
  expect(within(rows[0]!).getByText("Live")).toBeTruthy();
  expect(within(rows[0]!).queryByRole("button", { name: /Make .* live/ })).toBeNull();
  expect(within(rows[1]!).getByRole("button", { name: "Make aaaaaaaa live" })).toBeTruthy();
  // No numbered version labels (decision 0014, amended 2026-11-20).
  expect(screen.queryByText(/\bv\d+\b/)).toBeNull();
  // A CLI deploy that was never published is named by source and short identity.
  expect(within(rows[2]!).getByText("CLI deploy")).toBeTruthy();
  expect(within(rows[2]!).getByText("cccccccc")).toBeTruthy();
  expect(within(rows[2]!).getByRole("button", { name: "Make cccccccc live" })).toBeTruthy();
  expect(screen.queryByText("Restore")).toBeNull();
  expect(within(rows[1]!).getByRole("link", { name: "Compare" }).getAttribute("href")).toBe(
    "/deployments/versions/v1",
  );
  // Secondary columns drop at phone width; release and status stay.
  expect(screen.getByRole("columnheader", { name: "Deployed" }).className).toContain("hidden");
  expect(screen.getByRole("columnheader", { name: "Release" }).className).not.toContain("hidden");

  await userEvent
    .setup()
    .click(within(rows[1]!).getByRole("button", { name: "Make aaaaaaaa live" }));
  expect(screen.getByText("Make aaaaaaaa live?")).toBeTruthy();
});

it("filters to Published releases", async () => {
  render(<DeploymentOverview initialOverview={overview} canManage initialView="versions" />);
  expect(screen.getByRole("tab", { name: "Published (2)" }).getAttribute("aria-selected")).toBe(
    "true",
  );
  expect(screen.getAllByRole("row")).toHaveLength(3);
  expect(screen.queryByText("CLI deploy")).toBeNull();
});
