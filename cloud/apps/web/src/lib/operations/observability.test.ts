import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getRequestLogOverview: vi.fn(),
  getRequestLogEntry: vi.fn(),
  retentionDays: vi.fn(async () => 7),
  getOrganizationUsageOverview: vi.fn(),
  getOrganizationTenantUsage: vi.fn(),
  getOrganizationEmbedChatUsage: vi.fn(),
  listAuditEvents: vi.fn(),
  organizationHasEntitlement: vi.fn(),
}));

vi.mock("@/lib/request-logs/store", () => ({
  getRequestLogOverview: mocks.getRequestLogOverview,
  getRequestLogEntry: mocks.getRequestLogEntry,
}));
vi.mock("@/lib/retention/store", () => ({ readProjectRetentionDays: mocks.retentionDays }));
vi.mock("@/lib/usage-metering/store", () => ({
  getOrganizationUsageOverview: mocks.getOrganizationUsageOverview,
  getOrganizationTenantUsage: mocks.getOrganizationTenantUsage,
  getOrganizationEmbedChatUsage: mocks.getOrganizationEmbedChatUsage,
}));
vi.mock("@/lib/audit/store", () => ({
  listAuditEvents: mocks.listAuditEvents,
  decodeAuditCursor: () => null,
}));
vi.mock("@/lib/billing/organization-entitlements", () => ({
  organizationHasEntitlement: mocks.organizationHasEntitlement,
}));
vi.mock("@/lib/projects/project-target", () => ({
  resolveProjectTarget: async () => ({
    status: "found",
    target: { project: { id: "project-id" } },
  }),
}));

import type { OperationActor, OperationDefinition } from "./define";
import { OperationError } from "./errors";
import { auditList, logsGet, logsQuery, usageGet } from "./observability";
import { runOperation } from "./run";

const run = (
  operation: unknown,
  raw: Record<string, unknown>,
  role: string,
  managementToken?: OperationActor["managementToken"],
) =>
  runOperation(
    operation as OperationDefinition,
    {
      userId: "user-id",
      organizationId: "organization-id",
      organizationSlug: "acme",
      role,
      via: managementToken ? "management-token" : "bearer",
      ...(managementToken ? { managementToken } : {}),
    },
    raw,
    { requestId: "req_test", origin: "https://cloud.hypequery.com" },
  );

describe("observability operations", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.organizationHasEntitlement.mockResolvedValue(true);
    mocks.getRequestLogOverview.mockResolvedValue({
      entries: [],
      summary: {},
      nextCursor: null,
    });
  });

  it("filters logs by the given fields and shows bodies only to roles that may see them", async () => {
    await run(logsQuery, { project: "analytics", status: "error", range: "1h" }, "member");
    expect(mocks.getRequestLogOverview).toHaveBeenLastCalledWith(
      "project-id",
      expect.objectContaining({
        status: "error",
        range: "1h",
        limit: 50,
        includeRequestBodies: true,
        includeEndUserLabels: false,
      }),
    );

    await run(logsQuery, { project: "analytics" }, "admin");
    expect(mocks.getRequestLogOverview).toHaveBeenLastCalledWith(
      "project-id",
      expect.objectContaining({ includeEndUserLabels: true }),
    );
  });

  it("never looks further back than the organisation keeps request history, and says how far", async () => {
    const days = async (range = "7d") => {
      const output = await run(logsQuery, { project: "analytics", range }, "member");
      const { since } = mocks.getRequestLogOverview.mock.lastCall![1];
      return [output, Math.round((Date.now() - since.getTime()) / 86_400_000)];
    };
    expect(await days()).toEqual([expect.objectContaining({ retentionDays: 7 }), 7]);
    mocks.retentionDays.mockResolvedValue(180);
    expect(await days()).toEqual([expect.objectContaining({ retentionDays: 180 }), 7]);
    expect(await days("90d")).toEqual([expect.objectContaining({ retentionDays: 180 }), 90]);
    // Longer than anything kept: everything there is.
    expect(await days("365d")).toEqual([expect.objectContaining({ retentionDays: 180 }), 180]);
    mocks.retentionDays.mockResolvedValue(3);
    expect(await days()).toEqual([expect.objectContaining({ retentionDays: 3 }), 3]);
    mocks.retentionDays.mockResolvedValue(7);
  });

  it("returns usage counters as JSON numbers", async () => {
    mocks.getOrganizationUsageOverview.mockResolvedValue({ currentMonth: { total: 42n } });
    mocks.getOrganizationTenantUsage.mockResolvedValue({ tenants: [] });
    mocks.getOrganizationEmbedChatUsage.mockResolvedValue({ totals: { tokens: 7n } });

    await expect(run(usageGet, {}, "member")).resolves.toEqual({
      queries: { currentMonth: { total: 42 } },
      tenants: { tenants: [] },
      embedChat: { totals: { tokens: 7 } },
    });
  });

  it("keeps the audit log to roles that may read it", async () => {
    await expect(run(auditList, {}, "member")).rejects.toBeInstanceOf(OperationError);
    mocks.listAuditEvents.mockResolvedValue({ events: [], nextCursor: null });
    await expect(run(auditList, { limit: "10" }, "admin")).resolves.toEqual({
      events: [],
      nextCursor: null,
    });
    expect(mocks.listAuditEvents).toHaveBeenCalledWith("organization-id", {
      cursor: null,
      limit: 10,
    });
  });

  it("refuses the audit log to an organisation whose plan lacks it, and nothing else", async () => {
    mocks.organizationHasEntitlement.mockResolvedValue(false);
    await expect(run(auditList, {}, "admin")).rejects.toMatchObject({
      code: "PLAN_FEATURE_REQUIRED",
    });
    expect(mocks.organizationHasEntitlement).toHaveBeenCalledWith(
      "organization-id",
      "audit-log-viewer",
    );
    expect(mocks.listAuditEvents).not.toHaveBeenCalled();
    await expect(run(logsQuery, { project: "analytics" }, "admin")).resolves.toBeDefined();
  });

  describe("logs.get", () => {
    const requestId = "3f1d9c2e-5b4a-4c8d-9e7f-1a2b3c4d5e6f";
    const entry = {
      requestId,
      tenantId: "northwind",
      endUser: { subjectHash: "a".repeat(64), label: null },
      datasetName: "shipments",
      releaseIdentity: "b".repeat(64),
      releaseVersion: "v12",
      requestBody: { kind: "dataset", dataset: "shipments", measures: ["late"] },
      durationMs: 42,
      responseRows: 1,
    };

    it("finds one request in the caller's project, with the release, version and query", async () => {
      mocks.getRequestLogEntry.mockResolvedValue(entry);

      await expect(
        run(logsGet, { project: "analytics", requestId: requestId.toUpperCase() }, "member"),
      ).resolves.toEqual({ entry, retentionDays: 7 });
      expect(mocks.getRequestLogEntry).toHaveBeenCalledWith("project-id", requestId, {
        includeRequestBodies: true,
        includeEndUserLabels: false,
      });
    });

    it("follows logs.query's rules for bodies and end-user labels", async () => {
      mocks.getRequestLogEntry.mockResolvedValue(entry);

      await run(logsGet, { project: "analytics", requestId }, "admin");
      expect(mocks.getRequestLogEntry).toHaveBeenLastCalledWith("project-id", requestId, {
        includeRequestBodies: true,
        includeEndUserLabels: true,
      });

      // A management token capped below logs:view-bodies sees no query values.
      await run(logsGet, { project: "analytics", requestId }, "admin", {
        id: "token-id",
        capabilities: ["workspace:view"],
        projectId: null,
      });
      expect(mocks.getRequestLogEntry).toHaveBeenLastCalledWith("project-id", requestId, {
        includeRequestBodies: false,
        includeEndUserLabels: false,
      });
    });

    it("refuses roles without workspace access before reading", async () => {
      await expect(
        run(logsGet, { project: "analytics", requestId }, "analyst"),
      ).rejects.toMatchObject({ code: "FORBIDDEN" });
      expect(mocks.getRequestLogEntry).not.toHaveBeenCalled();
    });

    it("answers not found for an ID outside the project, and refuses what isn't an ID", async () => {
      mocks.getRequestLogEntry.mockResolvedValue(null);
      await expect(
        run(logsGet, { project: "analytics", requestId }, "admin"),
      ).rejects.toMatchObject({ code: "REQUEST_NOT_FOUND" });

      await expect(
        run(logsGet, { project: "analytics", requestId: "orders%" }, "admin"),
      ).rejects.toMatchObject({ code: "INVALID_INPUT" });
      // An operation's own `req_…` ID is refused with which ID to give instead.
      await expect(
        run(logsGet, { project: "analytics", requestId: "req_0123456789abcdef" }, "admin"),
      ).rejects.toMatchObject({
        code: "INVALID_INPUT",
        issues: [
          {
            path: "requestId",
            message: expect.stringMatching(
              /x-hypequery-request-id.*com\.hypequery\/requestId.*req_/s,
            ),
          },
        ],
      });
      expect(mocks.getRequestLogEntry).toHaveBeenCalledTimes(1);
    });

    it("is a read-only operation under the project's logs", () => {
      expect(logsGet).toMatchObject({
        destructive: false,
        capability: "workspace:view",
        http: { method: "GET", path: "/projects/{project}/logs/{requestId}" },
      });
      expect(logsGet.surfaces?.connector).not.toBe(false);
    });
  });
});
