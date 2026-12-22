import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getOrganizationRequestContext: vi.fn(),
  listAuditEvents: vi.fn(),
}));

vi.mock("@/lib/organizations/request-context", () => ({
  getOrganizationRequestContext: mocks.getOrganizationRequestContext,
}));
vi.mock("@/lib/audit/store", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/audit/store")>();
  return {
    decodeAuditCursor: actual.decodeAuditCursor,
    encodeAuditCursor: actual.encodeAuditCursor,
    listAuditEvents: mocks.listAuditEvents,
  };
});
vi.mock("@/db", () => ({ db: {}, databaseDriver: "node-postgres" }));

import { encodeAuditCursor } from "@/lib/audit/store";
import { GET } from "./route";

function context(role: string) {
  return {
    membership: { role },
    organization: { id: "organization-id" },
    session: { user: { id: "user-id" } },
  };
}

const url = "https://cloud.hypequery.com/api/audit-events";

describe("audit log route", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.listAuditEvents.mockResolvedValue({ events: [], nextCursor: null });
  });

  it.each(["owner", "admin"])("serves the %s their own organization's events", async (role) => {
    mocks.getOrganizationRequestContext.mockResolvedValue(context(role));
    const response = await GET(new Request(url));
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(mocks.listAuditEvents).toHaveBeenCalledWith("organization-id", { cursor: null });
  });

  it.each(["member", "analyst", "superuser"])("refuses %s", async (role) => {
    mocks.getOrganizationRequestContext.mockResolvedValue(context(role));
    const response = await GET(new Request(url));
    expect(response.status).toBe(403);
    expect(mocks.listAuditEvents).not.toHaveBeenCalled();
  });

  afterEach(() => vi.unstubAllEnvs());

  it("refuses a self-hosted instance without a licence, and serves one with it", async () => {
    mocks.getOrganizationRequestContext.mockResolvedValue(context("owner"));
    vi.stubEnv("HYPEQUERY_CLOUD_REGION", "");
    const refused = await GET(new Request(url));
    expect(refused.status).toBe(403);
    await expect(refused.json()).resolves.toEqual({
      error:
        "Reading the audit log needs a hypequery self-hosted licence. Events are still recorded.",
    });
    expect(mocks.listAuditEvents).not.toHaveBeenCalled();

    vi.stubEnv("HYPEQUERY_EE_LICENSE_KEY", "hq_pro_example");
    expect((await GET(new Request(url))).status).toBe(200);
  });

  it("requires an organization", async () => {
    mocks.getOrganizationRequestContext.mockResolvedValue(null);
    expect((await GET(new Request(url))).status).toBe(401);
  });

  it("pages with a valid cursor and rejects a bad one", async () => {
    mocks.getOrganizationRequestContext.mockResolvedValue(context("admin"));
    const cursor = { createdAt: "2026-10-17 10:00:00.123456+00", id: "event-1" };
    await GET(new Request(`${url}?cursor=${encodeAuditCursor(cursor)}`));
    expect(mocks.listAuditEvents).toHaveBeenCalledWith("organization-id", { cursor });
    expect((await GET(new Request(`${url}?cursor=junk`))).status).toBe(400);
  });
});
