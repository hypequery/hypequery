// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

const mocks = vi.hoisted(() => ({
  role: "admin",
  enabled: true,
  refresh: vi.fn(),
  groups: vi.fn(),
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
vi.mock("@/ee/dashboard-access/access", () => ({ memberGroupsEnabled: async () => mocks.enabled }));
vi.mock("@/lib/dashboards/group-store", () => ({ readMemberGroups: mocks.groups }));
vi.mock("@/lib/organizations/member-queries", () => ({
  listOrganizationMembers: async () => [
    { id: "m2", userId: "u2", name: "Dev", email: "dev@acme.test", role: "member" },
  ],
}));

import GroupsPage from "./page";

const calls: [string, string][] = [];
beforeEach(() => {
  mocks.role = "admin";
  mocks.enabled = true;
  mocks.refresh.mockReset();
  mocks.groups
    .mockReset()
    .mockResolvedValue([
      { id: "g1", name: "CFO team", members: [{ memberId: "m1", name: "Finn", email: "f@a.co" }] },
    ]);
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
const show = async () => render(await GroupsPage());

it("is for Owners and Admins, and reads nothing for anyone else", async () => {
  mocks.role = "member";
  await show();
  expect(screen.getByText(/Ask an organisation owner or admin/)).toBeTruthy();
  expect(mocks.groups).not.toHaveBeenCalled();
});

it("with either entitlement, makes groups and offers members to add", async () => {
  await show();
  await userEvent.type(screen.getByRole("textbox", { name: "New group" }), "Board");
  await userEvent.click(screen.getByRole("button", { name: "Create group" }));
  await waitFor(() => expect(mocks.refresh).toHaveBeenCalled());
  expect(calls).toEqual([["POST", "/api/member-groups"]]);
  expect(screen.getByRole("combobox", { name: "Add a member to CFO team" })).toBeTruthy();
});

it("without one, only takes people out and deletes groups, and asks before deleting", async () => {
  mocks.enabled = false;
  await show();
  expect(screen.getByText(/needs an enterprise licence/)).toBeTruthy();
  expect(screen.queryByRole("textbox", { name: "New group" })).toBeNull();
  expect(screen.queryByRole("combobox")).toBeNull();
  await userEvent.click(screen.getByRole("button", { name: "Remove f@a.co from CFO team" }));
  await userEvent.click(screen.getByRole("button", { name: "Options for CFO team" }));
  expect(screen.queryByRole("menuitem", { name: "Rename" })).toBeNull();
  await userEvent.click(screen.getByRole("menuitem", { name: "Delete" }));
  expect(screen.getByText(/What was limited to it stays limited/)).toBeTruthy();
  expect(calls).toEqual([["DELETE", "/api/member-groups/g1/members/m1"]]);
  await userEvent.click(screen.getByRole("button", { name: "Delete" }));
  await waitFor(() => expect(calls.at(-1)).toEqual(["DELETE", "/api/member-groups/g1"]));
});
