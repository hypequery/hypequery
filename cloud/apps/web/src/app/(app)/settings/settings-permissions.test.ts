import { beforeEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  role: "analyst",
  redirect: vi.fn((path: string) => {
    throw new Error(`REDIRECT:${path}`);
  }),
  usage: vi.fn(),
  tenantUsage: vi.fn(),
  chatUsage: vi.fn(),
  targets: vi.fn(),
  currentTarget: vi.fn(),
  connected: vi.fn(),
  connection: vi.fn(),
  uploads: vi.fn(),
}));

vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("next/navigation", () => ({ redirect: mocks.redirect }));
vi.mock("@/lib/organizations/request-context", () => ({
  getOrganizationContext: async () => ({
    membership: { role: mocks.role },
    organization: { id: "org", name: "Acme" },
    session: { user: { id: "user", email: "dev@acme.test" } },
  }),
}));
vi.mock("@/lib/usage-metering/store", () => ({
  getOrganizationUsageOverview: mocks.usage,
  getOrganizationTenantUsage: mocks.tenantUsage,
  getOrganizationEmbedChatUsage: mocks.chatUsage,
}));
vi.mock("@/lib/projects/provisioning", () => ({
  listDeploymentTargets: mocks.targets,
  getDefaultDeploymentTarget: mocks.currentTarget,
}));
vi.mock("@/lib/clickhouse/connection-store", () => ({
  listConnectedClickHouseProjectIds: mocks.connected,
  getClickHouseConnection: mocks.connection,
}));
vi.mock("@/lib/uploads/availability", () => ({ uploadAvailability: mocks.uploads }));

import ClickHouseSettingsPage from "./clickhouse/page";
import SettingsPage from "./page";
import ProjectsSettingsPage from "./projects/page";
import UsagePage from "./usage/page";

beforeEach(() => {
  vi.clearAllMocks();
  mocks.role = "analyst";
});

it("lands Analysts on dashboards instead of an inaccessible connection", async () => {
  await expect(SettingsPage()).rejects.toThrow("REDIRECT:/settings/dashboards");
});

it("redirects before loading organisation usage for a role without workspace:view", async () => {
  await expect(UsagePage()).rejects.toThrow("REDIRECT:/settings/dashboards");
  expect(mocks.usage).not.toHaveBeenCalled();
  expect(mocks.tenantUsage).not.toHaveBeenCalled();
  expect(mocks.chatUsage).not.toHaveBeenCalled();
});

it("redirects before loading project inventory for a role without workspace:view", async () => {
  await expect(ProjectsSettingsPage()).rejects.toThrow("REDIRECT:/settings/dashboards");
  expect(mocks.targets).not.toHaveBeenCalled();
  expect(mocks.currentTarget).not.toHaveBeenCalled();
  expect(mocks.connected).not.toHaveBeenCalled();
});

it("redirects Analysts before reading the connection", async () => {
  await expect(ClickHouseSettingsPage()).rejects.toThrow("REDIRECT:/settings/dashboards");
  expect(mocks.currentTarget).not.toHaveBeenCalled();
  expect(mocks.connection).not.toHaveBeenCalled();
  expect(mocks.uploads).not.toHaveBeenCalled();
});

it("shows Developers the connection without the upload controls only managers get", async () => {
  mocks.role = "member";
  mocks.currentTarget.mockResolvedValue({ project: { id: "project" } });
  mocks.connection.mockResolvedValue(null);
  await expect(ClickHouseSettingsPage()).resolves.toBeTruthy();
  expect(mocks.connection).toHaveBeenCalledWith("org", "project");
  expect(mocks.uploads).not.toHaveBeenCalled();
});
