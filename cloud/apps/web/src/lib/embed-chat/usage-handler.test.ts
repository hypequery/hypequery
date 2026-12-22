import { describe, expect, it, vi } from "vitest";
import { handleEmbedUsageRequest } from "./usage-handler";

// A refusal is recorded in the project's request log; not under test here.
vi.mock("@/lib/request-logs/access-refusal-recorder", () => ({
  recordAccessRefusal: vi.fn(),
  refusalPath: () => "/embed",
}));

const TARGET = { project: "acme-analytics", environment: "production" };
const NOW = new Date("2026-10-21T18:30:00Z");

function call(overrides: Record<string, unknown> = {}) {
  const messagesToday = vi.fn(async () => 48);
  const tenantMessagesToday = vi.fn(async () => 300);
  const response = handleEmbedUsageRequest(
    new Request("https://acme.hypequery.app/embed/usage"),
    TARGET,
    {
      authenticate: async () =>
        ({
          ok: true,
          credential: { projectId: "project-1" },
          subject: "user-17",
          tenantId: "northwind",
          permissionSet: { id: "ps-1", datasets: {} },
        }) as never,
      readPermissionSet: async () => ({
        limits: { messagesPerUserPerDay: 50, messagesPerTenantPerDay: 1_000 },
      }),
      store: { messagesToday, tenantMessagesToday },
      now: () => NOW,
      ...overrides,
    },
  );
  return { response, messagesToday };
}

describe("embed usage", () => {
  it("reports the end user's messages left today and when they reset", async () => {
    const { response, messagesToday } = call();
    expect(await (await response).json()).toEqual({
      messages: {
        used: 48,
        limit: 50,
        remaining: 2,
        resetsAt: "2026-10-22T00:00:00.000Z",
        tenantExhausted: false,
      },
    });
    expect(messagesToday).toHaveBeenCalledWith(
      { projectId: "project-1", tenantKey: "northwind", subject: "user-17" },
      NOW,
    );
  });

  it("has nothing left when the tenant's shared limit is spent", async () => {
    const { response } = call({
      store: { messagesToday: async () => 3, tenantMessagesToday: async () => 1_000 },
    });
    expect((await (await response).json()).messages).toMatchObject({
      remaining: 0,
      tenantExhausted: true,
    });
  });

  it("refuses without a token, or once the permission set is gone", async () => {
    expect(
      (
        await call({ authenticate: async () => ({ ok: false, reason: "unauthenticated" }) })
          .response
      ).status,
    ).toBe(401);
    expect((await call({ readPermissionSet: async () => null }).response).status).toBe(403);
  });
});
