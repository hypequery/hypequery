import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ record: vi.fn(async () => undefined) }));
vi.mock("@/lib/request-logs/access-refusal-recorder", () => ({
  recordAccessRefusal: mocks.record,
  refusalPath: (request: Request) => new URL(request.url).pathname,
}));

import { ACCESS_REFUSAL_CODES, REFUSAL_REASONS } from "@/lib/request-logs/access-refusals";
import { endUserRefusal, refuseEndUserRequest } from "./request";

const request = () =>
  new Request("https://acme.hypequery.test/embed/threads?x=1", { method: "POST" });

async function observed(response: Response) {
  return {
    status: response.status,
    headers: [...response.headers.entries()].sort(([a], [b]) => a.localeCompare(b)),
    body: await response.text(),
  };
}

beforeEach(() => mocks.record.mockClear());

describe("end-user refusals", () => {
  it("answers every cause in a group exactly like an unattributed refusal", async () => {
    for (const code of ACCESS_REFUSAL_CODES) {
      const reason =
        REFUSAL_REASONS[code].callerResponse === "unauthenticated"
          ? "unauthenticated"
          : "tenant-forbidden";
      const refused = await refuseEndUserRequest(
        {
          ok: false,
          reason,
          refusal: { code, projectId: "proj-1", credentialId: "cred-1", tenantId: "northwind" },
        },
        request(),
      );
      expect(await observed(refused)).toEqual(await observed(endUserRefusal(reason)));
    }
  });

  it("records the cause in the owning project's history, without the query string", async () => {
    const refusal = {
      code: "HQ_CLOUD_ACCESS_TOKEN_EXPIRED" as const,
      projectId: "proj-1",
      credentialId: "cred-1",
    };
    const response = await refuseEndUserRequest(
      { ok: false, reason: "unauthenticated", refusal },
      request(),
    );
    expect(mocks.record).toHaveBeenCalledWith(
      refusal,
      { transport: "rest", method: "POST", path: "/embed/threads" },
      response,
    );
  });

  it("records nothing for a refusal no project can be attributed", async () => {
    await refuseEndUserRequest({ ok: false, reason: "unauthenticated" }, request());
    expect(mocks.record).not.toHaveBeenCalled();
  });
});
