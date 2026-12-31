import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  context: vi.fn(),
  target: vi.fn(),
  entry: vi.fn(),
  overview: vi.fn(),
  retention: vi.fn(),
}));
vi.mock("@/db", () => ({ db: {} }));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("next/navigation", () => ({
  redirect: (url: string) => {
    throw new Error(`redirect:${url}`);
  },
}));
vi.mock("@/components/logs/request-log-workspace", () => ({ RequestLogWorkspace: () => null }));
vi.mock("@/components/logs/tenant-activity", () => ({ TenantActivity: () => null }));
vi.mock("@/lib/organizations/request-context", () => ({ getOrganizationContext: mocks.context }));
vi.mock("@/lib/projects/provisioning", () => ({ getDefaultDeploymentTarget: mocks.target }));
vi.mock("@/lib/clickhouse/connection-store", () => ({ hasClickHouseConnection: async () => true }));
vi.mock("@/lib/deployments/drafts", () => ({ listProjectDrafts: async () => [] }));
vi.mock("@/lib/deployments/impact/draft-impact", () => ({ readDraftBreakingWarning: vi.fn() }));
vi.mock("@/lib/request-logs/assistant-store", () => ({ getAssistantLogOverview: vi.fn() }));
vi.mock("@/lib/retention/store", () => ({ readRetention: mocks.retention }));
vi.mock("@/lib/request-logs/tenant-activity", () => ({ getTenantActivity: vi.fn() }));
vi.mock("@/lib/request-logs/store", () => ({
  getRequestLogEntry: mocks.entry,
  getRequestLogOverview: mocks.overview,
}));

import Page from "./page";

const REQUEST_ID = "3f1d9c2e-5b4a-4c8d-9e7f-1a2b3c4d5e6f";
const entry = { requestId: REQUEST_ID };
type Props = {
  retentionDays: number;
  initialFilters: { timeRange: string };
  linkedRequest: { entry: unknown; notFoundMessage: string } | null;
};
const props = async (search: Record<string, string>) =>
  ((await Page({ searchParams: Promise.resolve(search) })) as { props: Props }).props;

beforeEach(() => {
  vi.clearAllMocks();
  mocks.context.mockResolvedValue({ organization: { id: "org" }, membership: { role: "member" } });
  mocks.target.mockResolvedValue({
    project: { id: "project", name: "Analytics", currentRevision: "r" },
    target: { project: "analytics" },
  });
  mocks.overview.mockResolvedValue({
    entries: [],
    summary: {},
    nextCursor: null,
  });
  mocks.entry.mockResolvedValue(entry);
  mocks.retention.mockResolvedValue({ requestLogs: null, chats: null, auditLog: null });
});

describe("Logs ?request=", () => {
  it("reads the named request in the selected project, with this role's fields", async () => {
    const { linkedRequest } = await props({ request: REQUEST_ID.toUpperCase(), status: "error" });

    expect(mocks.entry).toHaveBeenCalledWith("project", REQUEST_ID, {
      includeRequestBodies: true,
      includeEndUserLabels: false,
    });
    expect(linkedRequest?.entry).toBe(entry);
  });

  it("says when the ID isn't in this project, without hinting at any other", async () => {
    mocks.entry.mockResolvedValue(null);
    const { linkedRequest } = await props({ request: REQUEST_ID });
    expect(linkedRequest?.entry).toBeNull();
    expect(linkedRequest?.notFoundMessage).toContain("No request with this ID in Analytics");
  });

  it("goes back, and says it does, as far as the organisation keeps request logs", async () => {
    mocks.entry.mockResolvedValue(null);
    const byDefault = await props({ request: REQUEST_ID, range: "90d" });
    expect(byDefault.retentionDays).toBe(7);
    expect(byDefault.initialFilters.timeRange).toBe("7d");
    expect(byDefault.linkedRequest?.notFoundMessage).toContain("last 7 days");

    mocks.retention.mockResolvedValue({ requestLogs: 180, chats: null, auditLog: null });
    const longer = await props({ request: REQUEST_ID, range: "90d" });
    expect(mocks.retention).toHaveBeenLastCalledWith("org");
    expect(longer.retentionDays).toBe(180);
    expect(longer.initialFilters.timeRange).toBe("90d");
    expect(longer.linkedRequest?.notFoundMessage).toContain("kept for 180 days");
  });

  it("ignores a malformed or missing ID without reading", async () => {
    expect((await props({ request: "orders" })).linkedRequest).toBeNull();
    expect((await props({})).linkedRequest).toBeNull();
    expect(mocks.entry).not.toHaveBeenCalled();
  });

  it("refuses Analyst access before reading", async () => {
    mocks.context.mockResolvedValue({
      organization: { id: "org" },
      membership: { role: "analyst" },
    });
    expect(await Page({ searchParams: Promise.resolve({ request: REQUEST_ID }) })).toBeTruthy();
    expect(mocks.entry).not.toHaveBeenCalled();
  });
});
