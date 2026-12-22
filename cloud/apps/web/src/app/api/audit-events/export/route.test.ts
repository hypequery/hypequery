import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getOrganizationRequestContext: vi.fn(),
  listAuditEvents: vi.fn(),
  organizationHasEntitlement: vi.fn(),
}));

vi.mock("@/lib/organizations/request-context", () => ({
  getOrganizationRequestContext: mocks.getOrganizationRequestContext,
}));
vi.mock("@/lib/audit/store", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/audit/store")>();
  return { decodeAuditCursor: actual.decodeAuditCursor, listAuditEvents: mocks.listAuditEvents };
});
vi.mock("@/lib/billing/organization-entitlements", () => ({
  organizationHasEntitlement: mocks.organizationHasEntitlement,
}));
vi.mock("@/db", () => ({ db: {}, databaseDriver: "node-postgres" }));

import { GET } from "./route";

const url = "https://cloud.hypequery.com/api/audit-events/export";
const context = (role: string) => ({
  membership: { role },
  organization: { id: "organization-id" },
  session: { user: { id: "user-id" } },
});
const event = {
  id: "event-1",
  projectId: null,
  actorType: "system" as const,
  actorUserId: null,
  actorName: null,
  actorEmail: null,
  actorCredentialId: null,
  action: "release.published",
  targetType: "release",
  targetId: "v3",
  metadata: {},
  createdAt: "2026-12-01T09:30:00.000Z",
};

describe("audit log export route", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.organizationHasEntitlement.mockResolvedValue(true);
    mocks.getOrganizationRequestContext.mockResolvedValue(context("admin"));
    mocks.listAuditEvents.mockResolvedValue({ events: [event], nextCursor: null });
  });

  it("downloads the organisation's own log as CSV", async () => {
    const response = await GET(new Request(url));
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("text/csv; charset=utf-8");
    expect(response.headers.get("content-disposition")).toMatch(
      /^attachment; filename="audit-log-\d{4}-\d{2}-\d{2}\.csv"$/,
    );
    expect(response.headers.get("cache-control")).toBe("no-store");
    const lines = (await response.text()).trimEnd().split("\r\n");
    expect(lines).toHaveLength(2);
    expect(lines[1]).toContain("2026-12-01T09:30:00.000Z,System,system,");
    expect(mocks.listAuditEvents).toHaveBeenCalledWith("organization-id", {
      cursor: null,
      limit: 100,
    });
  });

  it("serves NDJSON when asked and refuses a format it doesn't know", async () => {
    const response = await GET(new Request(`${url}?format=ndjson`));
    expect(response.headers.get("content-type")).toBe("application/x-ndjson; charset=utf-8");
    expect(JSON.parse((await response.text()).trim())).toMatchObject({ id: "event-1" });
    expect((await GET(new Request(`${url}?format=xlsx`))).status).toBe(400);
  });

  it.each(["member", "analyst"])("refuses %s", async (role) => {
    mocks.getOrganizationRequestContext.mockResolvedValue(context(role));
    expect((await GET(new Request(url))).status).toBe(403);
    expect(mocks.listAuditEvents).not.toHaveBeenCalled();
  });

  it("requires an organisation", async () => {
    mocks.getOrganizationRequestContext.mockResolvedValue(null);
    expect((await GET(new Request(url))).status).toBe(401);
  });

  it("refuses an organisation whose plan lacks it, and reads nothing", async () => {
    mocks.getOrganizationRequestContext.mockResolvedValue(context("owner"));
    mocks.organizationHasEntitlement.mockResolvedValue(false);
    const refused = await GET(new Request(url));
    expect(refused.status).toBe(402);
    await expect(refused.json()).resolves.toEqual({
      error: "This organisation's plan doesn't include the audit log. Events are still recorded.",
    });
    expect(mocks.organizationHasEntitlement).toHaveBeenCalledWith(
      "organization-id",
      "audit-log-export",
    );
    expect(mocks.listAuditEvents).not.toHaveBeenCalled();
  });
});
