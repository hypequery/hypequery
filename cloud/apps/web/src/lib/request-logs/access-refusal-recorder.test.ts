import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  finish: vi.fn(async () => undefined),
  create: vi.fn(),
}));
vi.mock("./gateway-recorder", () => ({
  createGatewayInvocationRecord: mocks.create,
}));

import {
  ACCESS_REFUSALS_PER_PROJECT_PER_MINUTE,
  recordAccessRefusal,
  resetAccessRefusalWindows,
} from "./access-refusal-recorder";

const REFUSAL = {
  code: "HQ_CLOUD_ACCESS_TENANT_DISABLED" as const,
  projectId: "proj-1",
  credentialId: "cred-1",
  tenantId: "northwind",
  subject: "auth0|user-17",
};
const REQUEST = { transport: "rest" as const, method: "POST", path: "/orders/query" };

beforeEach(() => {
  resetAccessRefusalWindows();
  mocks.finish.mockReset();
  mocks.create.mockReset();
  mocks.create.mockImplementation(() => ({ requestId: "r", finish: mocks.finish }));
});

describe("access refusal recorder", () => {
  it("logs the refusal as an access row with its specific code, the subject only as metering input", async () => {
    const response = Response.json(
      { error: { code: "HQ_CLOUD_GATEWAY_TENANT_FORBIDDEN" } },
      {
        status: 403,
      },
    );
    await recordAccessRefusal(REFUSAL, REQUEST, response);
    expect(mocks.create).toHaveBeenCalledWith(
      expect.objectContaining({
        projectId: "proj-1",
        transport: "rest",
        operation: "access",
        method: "POST",
        path: "/orders/query",
        actorKind: "credential",
        actorId: "cred-1",
        tenantId: "northwind",
        cacheStatus: "not-applicable",
      }),
      // Hashed into the pseudonym by the gateway recorder, never stored as is.
      { endUserSubject: "auth0|user-17" },
    );
    const [start] = mocks.create.mock.calls[0]!;
    expect(JSON.stringify(start)).not.toContain("auth0|user-17");
    expect(start.traceId).toMatch(/^[0-9a-f]{32}$/);
    expect(mocks.finish).toHaveBeenCalledWith(response, {
      outcomeCategory: "forbidden",
      failureCode: "HQ_CLOUD_ACCESS_TENANT_DISABLED",
    });
  });

  it("caps refusals per project per minute, so a replayed token can't flood history", async () => {
    const now = Date.parse("2026-11-14T12:00:00Z");
    for (let i = 0; i < ACCESS_REFUSALS_PER_PROJECT_PER_MINUTE + 5; i += 1) {
      await recordAccessRefusal(REFUSAL, REQUEST, new Response(null, { status: 403 }), now);
    }
    expect(mocks.create).toHaveBeenCalledTimes(ACCESS_REFUSALS_PER_PROJECT_PER_MINUTE);
    // Another project has its own allowance, and the window resets.
    await recordAccessRefusal(
      { ...REFUSAL, projectId: "proj-2" },
      REQUEST,
      new Response(null, { status: 403 }),
      now,
    );
    await recordAccessRefusal(REFUSAL, REQUEST, new Response(null, { status: 403 }), now + 60_000);
    expect(mocks.create).toHaveBeenCalledTimes(ACCESS_REFUSALS_PER_PROJECT_PER_MINUTE + 2);
  });

  it("never throws: the refusal is answered whether or not it was logged", async () => {
    mocks.create.mockImplementation(() => {
      throw new Error("database down");
    });
    await expect(
      recordAccessRefusal(REFUSAL, REQUEST, new Response(null, { status: 403 })),
    ).resolves.toBeUndefined();
  });
});
