import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  authorize: vi.fn(),
  memberRunQuery: vi.fn(),
  readDraftDeploymentContract: vi.fn(),
}));
vi.mock("@/lib/control-plane/drafts", () => ({
  readDraftDeploymentContract: mocks.readDraftDeploymentContract,
}));
vi.mock("@/lib/semantic-draft/request", () => ({
  authorizeSemanticDraftRequest: mocks.authorize,
  json: (body: unknown, status = 200) => Response.json(body, { status }),
}));
vi.mock("@/lib/analyses/member-query", () => ({ memberRunQuery: mocks.memberRunQuery }));

import { POST } from "./route";

const target = { project: "acme:analytics", environment: "production" };
const request = (body: unknown) =>
  new Request("https://cloud.hypequery.com/api/assistant/answers", {
    method: "POST",
    headers: { "content-type": "application/json", origin: "https://cloud.hypequery.com" },
    body: JSON.stringify(body),
  });

describe("answer card queries", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.authorize.mockResolvedValue({ target: { target }, userId: "user-id" });
  });

  it("runs the card's query on Production as the member", async () => {
    const runQuery = vi.fn(async () => ({ ok: true, rows: [{ revenue: 9 }] }));
    mocks.memberRunQuery.mockReturnValue(runQuery);
    const sent = request({ dataset: "orders", query: { measures: ["revenue"] } });
    const response = await POST(sent);
    expect(await response.json()).toEqual({ rows: [{ revenue: 9 }] });
    // Strictly same-origin; the query runs as the member the route authenticated.
    expect(mocks.authorize).toHaveBeenCalledWith(sent, true, "chat:ask");
    expect(mocks.memberRunQuery).toHaveBeenCalledWith({
      request: sent,
      member: { userId: "user-id" },
      target,
    });
    expect(runQuery).toHaveBeenCalledWith("orders", { measures: ["revenue"] });
  });

  it("names the gateway request behind the card's rows, refusals included", async () => {
    mocks.memberRunQuery.mockReturnValue(async () => ({
      ok: true,
      rows: [],
      requestId: "3f1d9c2e-5b4a-4c8d-9e7f-1a2b3c4d5e6f",
    }));
    const ok = await POST(request({ dataset: "orders", query: { measures: ["revenue"] } }));
    expect(ok.headers.get("x-hypequery-request-id")).toBe("3f1d9c2e-5b4a-4c8d-9e7f-1a2b3c4d5e6f");
    mocks.memberRunQuery.mockReturnValue(async () => ({
      ok: false,
      status: 403,
      message: "No.",
      requestId: "refused-request",
    }));
    const refused = await POST(request({ dataset: "orders", query: { measures: ["revenue"] } }));
    expect(refused.status).toBe(403);
    expect(refused.headers.get("x-hypequery-request-id")).toBe("refused-request");
  });

  it("runs a draft's card on its staging release, not Production", async () => {
    const runQuery = vi.fn(async () => ({ ok: true, rows: [{ revenue: 3 }] }));
    mocks.memberRunQuery.mockReturnValue(runQuery);
    const staging = { projectId: "env", source: "chat", deployment: { datasets: [] } };
    mocks.readDraftDeploymentContract.mockResolvedValue(staging);
    mocks.authorize.mockResolvedValue({
      target: { target, project: { id: "env" } },
      userId: "user-id",
      draftId: "draft-id",
    });
    const sent = request({ dataset: "orders", query: { measures: ["revenue"] } });
    expect(await (await POST(sent)).json()).toEqual({ rows: [{ revenue: 3 }] });
    const options = mocks.memberRunQuery.mock.calls[0]![0];
    expect(options.draftId).toBe("draft-id");
    expect(await options.readActive()).toBe(staging);
    // A draft with nothing staged yet can't be queried.
    mocks.readDraftDeploymentContract.mockResolvedValue(undefined);
    expect((await POST(request({ dataset: "orders", query: { measures: ["x"] } }))).status).toBe(
      409,
    );
  });

  it("passes refusals on with their status", async () => {
    mocks.memberRunQuery.mockReturnValue(async () => ({
      ok: false,
      status: 400,
      message: '"accounts" is scoped by tenant',
    }));
    const response = await POST(request({ dataset: "accounts", query: { measures: ["n"] } }));
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: '"accounts" is scoped by tenant' });
  });

  it("refuses a malformed query and an unauthorized request", async () => {
    expect((await POST(request({ dataset: "orders", query: { sql: "DROP" } }))).status).toBe(400);
    mocks.authorize.mockResolvedValue({ response: Response.json({}, { status: 403 }) });
    expect((await POST(request({ dataset: "orders", query: { measures: ["x"] } }))).status).toBe(
      403,
    );
    expect(mocks.memberRunQuery).not.toHaveBeenCalled();
  });
});
