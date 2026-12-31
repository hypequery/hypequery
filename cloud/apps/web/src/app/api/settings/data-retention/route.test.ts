import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { signLicense } from "@/lib/entitlements/license.fixtures";
import type { RetentionSettings } from "@/lib/retention/periods";

const mocks = vi.hoisted(() => ({
  settings: { requestLogs: null, chats: null, auditLog: null } as Record<string, number | null>,
  execute: vi.fn(async () => ({ rows: [{ id: "event" }] })),
  context: vi.fn(),
  sameOrigin: vi.fn(() => true),
}));
// The real rules over a database holding one saved row; the SQL runs in custom-retention.isolation.
vi.mock("@/db", () => ({
  databaseDriver: "node-postgres",
  db: {
    select: () => ({
      from: () => ({ where: () => ({ limit: async () => [mocks.settings] }) }),
    }),
    execute: mocks.execute,
  },
}));
vi.mock("@/lib/entitlements/license-public-keys", async () => ({
  LICENSE_PUBLIC_KEYS: [(await import("@/lib/entitlements/license.fixtures")).TEST_PUBLIC_KEY],
}));
vi.mock("@/lib/http/same-origin", () => ({ isSameOriginRequest: mocks.sameOrigin }));
vi.mock("@/lib/organizations/request-context", () => ({
  getOrganizationRequestContext: mocks.context,
}));

import { PUT } from "./route";

const DAY_MS = 24 * 60 * 60 * 1_000;
/** A self-hosted instance whose licence ends this many days from now; null has none. */
const licensedFor = (days: number | null) => {
  vi.stubEnv("HYPEQUERY_CLOUD_REGION", "");
  vi.stubEnv(
    "HYPEQUERY_EE_LICENSE_KEY",
    days === null
      ? ""
      : signLicense({ expiresAt: new Date(Date.now() + days * DAY_MS).toISOString() }),
  );
};
const saved = (settings: Partial<RetentionSettings>) => {
  mocks.settings = { requestLogs: null, chats: null, auditLog: null, ...settings };
};
const as = (role: string) =>
  mocks.context.mockResolvedValue({
    organization: { id: "org" },
    membership: { role },
    session: { user: { id: "user" } },
  });
const put = async (body: unknown) => {
  const response = await PUT(
    new Request("https://app.example/api/settings/data-retention", {
      method: "PUT",
      body: JSON.stringify(body),
    }),
  );
  return { status: response.status, body: await response.json() };
};

beforeEach(() => {
  vi.clearAllMocks();
  mocks.sameOrigin.mockReturnValue(true);
  saved({});
  as("owner");
  licensedFor(365);
});
afterEach(() => vi.unstubAllEnvs());

describe("PUT /api/settings/data-retention", () => {
  it.each(["owner", "admin"])("saves a longer period for a licensed %s", async (role) => {
    as(role);
    expect(await put({ requestLogs: 30 })).toEqual({
      status: 200,
      body: { settings: { requestLogs: 30, chats: null, auditLog: null } },
    });
    expect(mocks.execute).toHaveBeenCalledOnce();
  });

  it("keeps the feature on through the grace period, then turns it off", async () => {
    licensedFor(-13);
    expect((await put({ requestLogs: 30 })).status).toBe(200);
    licensedFor(-15);
    mocks.execute.mockClear();
    expect((await put({ requestLogs: 30 })).status).toBe(402);
    expect(mocks.execute).not.toHaveBeenCalled();
  });

  it("refuses a custom period without a licence, even a confirmed one", async () => {
    licensedFor(null);
    const refused = await put({ chats: 30, confirmDeletion: true });
    expect(refused.status).toBe(402);
    expect(refused.body.error).toContain("doesn't include custom data retention");
    expect(mocks.execute).not.toHaveBeenCalled();
  });

  it("lets an ended licence's period return to the default, and nothing else", async () => {
    licensedFor(-15);
    saved({ requestLogs: 30, chats: 30 });
    // The default's own number counts as the default.
    expect((await put({ chats: 90 })).body.settings).toEqual({
      requestLogs: 30,
      chats: null,
      auditLog: null,
    });
    // Shorter than what was saved, so it needs an answer first.
    expect(await put({ requestLogs: null })).toMatchObject({
      status: 409,
      body: { shortened: ["requestLogs"] },
    });
    expect((await put({ requestLogs: null, confirmDeletion: true })).status).toBe(200);
    expect((await put({ requestLogs: null, chats: 60 })).status).toBe(402);
  });

  it("saves nothing shorter until it is confirmed", async () => {
    const asked = await put({ requestLogs: 3, chats: 120, auditLog: 90 });
    expect(asked).toMatchObject({ status: 409, body: { shortened: ["requestLogs", "auditLog"] } });
    expect(mocks.execute).not.toHaveBeenCalled();
    const confirmed = await put({
      requestLogs: 3,
      chats: 120,
      auditLog: 90,
      confirmDeletion: true,
    });
    expect(confirmed.status).toBe(200);
  });

  it("writes nothing when nothing changes", async () => {
    saved({ chats: 30 });
    expect((await put({ chats: 30, requestLogs: 7 })).status).toBe(200);
    expect(mocks.execute).not.toHaveBeenCalled();
  });

  it.each(["member", "analyst", "unknown"])("is not for the %s role", async (role) => {
    as(role);
    expect((await put({ requestLogs: 30 })).status).toBe(403);
    expect((await put({ requestLogs: null })).status).toBe(403);
    expect(mocks.execute).not.toHaveBeenCalled();
  });

  it("needs an organisation and the app's own origin", async () => {
    mocks.context.mockResolvedValue(null);
    expect((await put({ requestLogs: 30 })).status).toBe(401);
    mocks.sameOrigin.mockReturnValue(false);
    expect((await put({ requestLogs: 30 })).status).toBe(403);
  });

  it.each([
    { requestLogs: 0 },
    { requestLogs: 366 },
    { chats: 731 },
    { auditLog: 89 },
    { auditLog: 3_651 },
    { requestLogs: 1.5 },
    { requestLogs: "30" },
    { organizationId: "another", requestLogs: 30 },
  ])("refuses %j", async (body) => {
    expect((await put({ ...body, confirmDeletion: true })).status).toBe(400);
    expect(mocks.execute).not.toHaveBeenCalled();
  });
});
