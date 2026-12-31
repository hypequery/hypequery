// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

const mocks = vi.hoisted(() => ({
  role: "admin",
  enabled: true,
  refresh: vi.fn(),
  limits: vi.fn(),
  live: vi.fn(),
}));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("next/navigation", () => ({
  redirect: vi.fn(),
  useRouter: () => ({ refresh: mocks.refresh }),
}));
vi.mock("@/lib/organizations/request-context", () => ({
  getOrganizationContext: async () => ({
    membership: { role: mocks.role },
    organization: { id: "org-1", name: "Acme" },
    session: { user: { id: "user-1" } },
  }),
}));
vi.mock("@/lib/projects/provisioning", () => ({
  getDefaultDeploymentTarget: async () => ({ project: { id: "p1" }, target: {} }),
}));
vi.mock("@/lib/control-plane/active-contract", () => ({
  readActiveDeploymentContract: mocks.live,
}));
vi.mock("@/ee/dataset-access/access", () => ({ datasetAccessEnabled: async () => mocks.enabled }));
vi.mock("@/lib/dataset-access/limit-store", () => ({ readDatasetLimits: mocks.limits }));
vi.mock("@/lib/dashboards/group-store", () => ({
  readMemberGroups: async () => [
    { id: "g1", name: "Finance", members: [] },
    { id: "g2", name: "Board", members: [] },
  ],
}));

import {
  PAYROLL,
  publicDataset,
  release,
  VISITS,
} from "@/lib/dataset-access/dataset-access.fixture";
import DatasetAccessPage from "./page";

const LIMIT = {
  id: "l1",
  name: "payroll",
  tables: ["hr.payroll"],
  known: [
    { name: "payroll", tables: ["hr.payroll"] },
    { name: "visits", tables: ["web.visits"] },
  ],
  groups: [{ id: "g1", name: "Finance" }],
};
const calls: [string, string][] = [];
beforeEach(() => {
  mocks.role = "admin";
  mocks.enabled = true;
  mocks.refresh.mockReset();
  mocks.limits.mockReset().mockResolvedValue([LIMIT]);
  mocks.live.mockReset().mockResolvedValue({ deployment: release(PAYROLL, VISITS) });
  calls.length = 0;
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    calls.push([init?.method ?? "GET", url]);
    return Response.json({});
  });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});
const show = async () => render(await DatasetAccessPage());

it("is for Owners and Admins, and reads nothing for anyone else", async () => {
  mocks.role = "member";
  await show();
  expect(screen.getByText(/Ask an organisation owner or admin/)).toBeTruthy();
  expect(mocks.limits).not.toHaveBeenCalled();
});

it("says who can use each dataset, and what a limit doesn't stop", async () => {
  await show();
  expect(screen.getByText("Finance")).toBeTruthy();
  expect(screen.getByText("Everyone in the project")).toBeTruthy();
  expect(screen.getByText(/publish to it or roll it back/)).toBeTruthy();
  expect(screen.getByText(/A deploy key still publishes/)).toBeTruthy();
  expect(screen.getByText(/API keys can still query limited datasets/)).toBeTruthy();
  expect(screen.queryByRole("alert")).toBeNull();
});

it("offers groups with the entitlement, and none without it", async () => {
  await show();
  expect(screen.getByRole("combobox", { name: "Limit visits to a group" })).toBeTruthy();
  expect(screen.getByRole("combobox", { name: "Open payroll to another group" })).toBeTruthy();
  cleanup();
  mocks.enabled = false;
  await show();
  expect(screen.queryByRole("combobox")).toBeNull();
  expect(screen.getByText(/needs an enterprise licence/)).toBeTruthy();
});

it("asks before taking the dataset from a group, or opening it to everyone", async () => {
  mocks.enabled = false;
  await show();
  await userEvent.click(screen.getByRole("button", { name: "Take payroll away from Finance" }));
  expect(screen.getByText(/This is the last group/)).toBeTruthy();
  expect(calls).toEqual([]);
  await userEvent.click(screen.getByRole("button", { name: "Take away" }));
  await waitFor(() => expect(calls).toEqual([["DELETE", "/api/dataset-limits/l1/groups/g1"]]));
  await userEvent.click(screen.getByRole("button", { name: "Options for payroll" }));
  await userEvent.click(screen.getByRole("menuitem", { name: "Open to everyone" }));
  await userEvent.click(screen.getByRole("button", { name: "Open to everyone" }));
  await waitFor(() => expect(calls.at(-1)).toEqual(["DELETE", "/api/dataset-limits/l1"]));
});

it("warns when a limit has lost its dataset, and says what it keeps closed", async () => {
  mocks.live.mockResolvedValue({
    deployment: release(publicDataset("salaries", "hr.wages"), VISITS),
  });
  await show();
  expect(screen.getByRole("alert").textContent).toContain("“payroll” no longer finds its dataset");
  expect(screen.getByText("Keeps “salaries” closed.")).toBeTruthy();
  expect(screen.getByText("Closed because the limit on “payroll” lost its dataset.")).toBeTruthy();
});
