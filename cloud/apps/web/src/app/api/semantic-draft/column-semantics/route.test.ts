import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  semanticsSchema,
  semanticsContract,
  semanticGroups,
} from "@hypequery/onboard-engine/testing/column-semantics-fixture";
import { runColumnSemantics } from "@hypequery/onboard-engine/column-semantics";
const mocks = vi.hoisted(() => ({
  auth: vi.fn(),
  load: vi.fn(),
  save: vi.fn(),
  credentials: vi.fn(),
  verify: vi.fn(),
}));
vi.mock("@/lib/semantic-draft/request", () => ({
  authorizeSemanticDraftRequest: mocks.auth,
  json: (body: unknown, status = 200) => Response.json(body, { status }),
  draftErrorResponse: () =>
    Response.json({ error: "This draft changed. Reload." }, { status: 409 }),
}));
vi.mock("@/lib/semantic-draft/draft/store", () => ({
  loadOrCreateDraft: mocks.load,
  saveColumnSemantics: mocks.save,
  SemanticDraftConnectionError: class extends Error {},
}));
vi.mock("@/lib/clickhouse/connection-store", () => ({
  getStoredClickHouseConnection: mocks.credentials,
}));
vi.mock("@hypequery/onboard-engine/column-semantics-runner", () => ({
  verifyColumnSemantics: mocks.verify,
}));
import { POST } from "./route";
const binding = { dataset: "sales", measure: "revenue", column: "currency" };
const request = (extra: object = {}) =>
  new Request("https://cloud.example/api/semantic-draft/column-semantics", {
    method: "POST",
    body: JSON.stringify({ revision: 1, tables: ["sales"], unitBindings: [binding], ...extra }),
  });
beforeEach(async () => {
  vi.clearAllMocks();
  mocks.auth.mockResolvedValue({
    draftId: "draft",
    target: { target: { project: "acme:sales", environment: "production" } },
    userId: "owner",
  });
  mocks.load.mockResolvedValue({
    revision: 1,
    archived: false,
    schema: semanticsSchema,
    contract: semanticsContract,
  });
  mocks.credentials.mockResolvedValue({ host: "customer" });
  mocks.verify.mockResolvedValue(
    await runColumnSemantics(semanticsSchema, semanticsContract, ["sales"], async () =>
      semanticGroups(),
    ),
  );
});
describe("column semantics endpoint", () => {
  it("returns authorization failures before reading customer state", async () => {
    mocks.auth.mockResolvedValue({
      response: Response.json({ error: "Forbidden" }, { status: 403 }),
    });
    expect((await POST(request())).status).toBe(403);
    expect(mocks.load).not.toHaveBeenCalled();
    expect(mocks.verify).not.toHaveBeenCalled();
  });
  it("rejects stale revisions, unsupported tables and invalid unit bindings before data reads", async () => {
    for (const extra of [
      { revision: 2 },
      { tables: ["foreign"] },
      { unitBindings: [{ ...binding, column: "foreign" }] },
      { unitBindings: [binding, binding] },
    ])
      expect((await POST(request(extra))).status).toBeGreaterThanOrEqual(400);
    expect(mocks.verify).not.toHaveBeenCalled();
    expect(mocks.save).not.toHaveBeenCalled();
  });
  it("passes explicit unit bindings to the runner and persists proof under the current authorized snapshot", async () => {
    const response = await POST(request());
    expect(response.status).toBe(200);
    expect(mocks.verify).toHaveBeenCalledWith(
      { host: "customer" },
      expect.any(Function),
      semanticsSchema,
      semanticsContract,
      ["sales"],
      [binding],
    );
    expect(mocks.save).toHaveBeenCalledWith(
      expect.objectContaining({ revision: 1 }),
      expect.objectContaining({ requestedBy: "owner" }),
      "owner",
    );
  });
  it("reports a conflicting proof save instead of returning success", async () => {
    mocks.save.mockRejectedValueOnce(new Error("CAS conflict"));
    expect((await POST(request())).status).toBe(409);
  });
});
