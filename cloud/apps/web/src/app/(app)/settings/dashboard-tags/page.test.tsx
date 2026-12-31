// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

const mocks = vi.hoisted(() => ({
  role: "admin",
  enabled: true,
  refresh: vi.fn(),
  access: vi.fn(),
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
vi.mock("@/ee/dashboard-access/access", () => ({
  dashboardAccessEnabled: async () => mocks.enabled,
}));
vi.mock("@/lib/dashboards/group-store", () => ({ readDashboardAccess: mocks.access }));
vi.mock("@/lib/organizations/member-queries", () => ({
  listOrganizationMembers: async () => [
    { id: "m2", userId: "u2", name: "Dev", email: "dev@acme.test", role: "member" },
  ],
}));

import DashboardTagsPage from "./page";

const calls: [string, string][] = [];
beforeEach(() => {
  mocks.role = "admin";
  mocks.enabled = true;
  mocks.refresh.mockReset();
  mocks.access.mockReset().mockResolvedValue({
    tags: [
      { id: "t1", name: "Finance", restricted: true, groups: [{ id: "g1", name: "CFO team" }] },
      { id: "t2", name: "Sales", restricted: false, groups: [] },
      { id: "t3", name: "Orphan", restricted: true, groups: [] },
    ],
    groups: [
      { id: "g1", name: "CFO team", members: [{ memberId: "m1", name: "Finn", email: "f@a.co" }] },
    ],
  });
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
const show = async () => render(await DashboardTagsPage());

it("is for Owners and Admins, and reads nothing for anyone else", async () => {
  mocks.role = "member";
  await show();
  expect(screen.getByText(/Ask an organisation owner or admin/)).toBeTruthy();
  expect(mocks.access).not.toHaveBeenCalled();
});

it("states the rule, that it isn't data security, and who sees what", async () => {
  await show();
  expect(screen.getByText(/a person needs access to each one/)).toBeTruthy();
  expect(screen.getByText(/not who can query the data/)).toBeTruthy();
  expect(screen.getByText("Everyone in the project")).toBeTruthy();
  expect(screen.getByText("No groups: only Owners and Admins")).toBeTruthy();
});

it("with the entitlement, makes groups and offers members and groups to add", async () => {
  await show();
  await userEvent.type(screen.getByRole("textbox", { name: "New group" }), "Board");
  await userEvent.click(screen.getByRole("button", { name: "Create group" }));
  await waitFor(() => expect(mocks.refresh).toHaveBeenCalled());
  expect(calls).toEqual([["POST", "/api/member-groups"]]);
  expect(screen.getByRole("combobox", { name: "Add a member to CFO team" })).toBeTruthy();
  expect(screen.getByRole("combobox", { name: "Limit Sales to a group" })).toBeTruthy();
});

it("without it, shows existing limits and only what takes access away or ends a limit", async () => {
  mocks.enabled = false;
  await show();
  expect(screen.getByText(/needs an enterprise licence/)).toBeTruthy();
  expect(screen.queryByRole("textbox", { name: "New group" })).toBeNull();
  expect(screen.queryByRole("combobox")).toBeNull();
  await userEvent.click(screen.getByRole("button", { name: "Take Finance away from CFO team" }));
  await userEvent.click(screen.getByRole("button", { name: "Remove f@a.co from CFO team" }));
  expect(calls).toEqual([
    ["DELETE", "/api/member-groups/g1/tags/t1"],
    ["DELETE", "/api/member-groups/g1/members/m1"],
  ]);
});

it("asks before opening a tag to everyone, and offers no delete until then", async () => {
  mocks.enabled = false;
  await show();
  await userEvent.click(screen.getByRole("button", { name: "Options for Finance" }));
  expect(screen.queryByRole("menuitem", { name: "Delete" })).toBeNull();
  await userEvent.click(screen.getByRole("menuitem", { name: "Open to everyone" }));
  expect(calls).toEqual([]);
  await userEvent.click(screen.getByRole("button", { name: "Open to everyone" }));
  await waitFor(() => expect(calls).toEqual([["DELETE", "/api/dashboard-tags/t1/restriction"]]));
});
