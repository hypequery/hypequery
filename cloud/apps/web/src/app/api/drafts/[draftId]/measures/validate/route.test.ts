import { beforeEach, describe, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({
  auth: vi.fn(),
  load: vi.fn(),
  managed: vi.fn(),
  validate: vi.fn(),
}));
vi.mock("@/lib/deployments/draft-resource", () => ({
  authorizeDraftResource: mocks.auth,
  draftResourceError: () => Response.json({ error: "Failed" }, { status: 500 }),
}));
vi.mock("@/lib/semantic-draft/draft/store", () => ({
  loadOrCreateDraft: mocks.load,
  readManagedBy: mocks.managed,
}));
vi.mock("@/lib/semantic-draft/edits/measure-edit", async (original) => ({
  ...(await original<object>()),
  validateMeasureEdits: mocks.validate,
}));
import { MAX_JSON_BODY_BYTES } from "@/lib/http/bounded-body";
import { POST } from "./route";
const dimensions = [
  {
    originalName: "status",
    name: "status",
    type: "string",
    field: "state",
    label: "Status",
    description: "",
    filterable: true,
    groupable: true,
  },
];
const body = { dataset: "orders", expectedRevision: 2, measures: [], dimensions };
const params = { params: Promise.resolve({ draftId: "draft-a" }) };
const request = (input: unknown = body) =>
  new Request("http://localhost/api/drafts/draft-a/measures/validate", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(input),
  });
beforeEach(() => {
  vi.clearAllMocks();
  mocks.auth.mockResolvedValue({
    target: { project: { id: "project" } },
    userId: "user",
    named: { source: "chat" },
  });
  mocks.load.mockResolvedValue({
    contract: { datasets: [] },
    schema: { tables: [] },
    revision: 2,
    archived: false,
  });
  mocks.managed.mockResolvedValue("chat");
  mocks.validate.mockReturnValue({ ok: true, contract: { datasets: [] } });
});
describe("shared dataset preview with dimensions", () => {
  it("passes dimension edits with measures/access to the existing validator without persisting", async () => {
    expect((await POST(request(), params)).status).toBe(200);
    expect(mocks.validate).toHaveBeenCalledWith(
      { datasets: [] },
      { tables: [] },
      "orders",
      [],
      undefined,
      dimensions,
      undefined,
    );
    expect(mocks.auth).toHaveBeenCalledWith(expect.any(Request), "draft-a", true);
  });
  it("refuses stale revisions and code-owned or archived drafts", async () => {
    for (const draft of [
      { revision: 3, archived: false },
      { revision: 2, archived: true },
    ]) {
      mocks.load.mockResolvedValue({ ...draft, contract: {}, schema: {} });
      expect((await POST(request(), params)).status).toBe(409);
    }
    mocks.load.mockResolvedValue({ revision: 2, archived: false });
    mocks.managed.mockResolvedValue("code");
    expect((await POST(request(), params)).status).toBe(409);
    expect(mocks.validate).not.toHaveBeenCalled();
  });
  it("preserves authorization refusals and reports invalid candidates", async () => {
    mocks.auth.mockResolvedValueOnce({
      response: Response.json({ error: "Forbidden" }, { status: 403 }),
    });
    expect((await POST(request(), params)).status).toBe(403);
    expect(mocks.load).not.toHaveBeenCalled();
    mocks.validate.mockReturnValue({
      ok: false,
      issues: [{ path: "$.datasets[0].dimensions[0].type", message: "Wrong type" }],
    });
    expect((await POST(request(), params)).status).toBe(422);
  });
  it("forwards bounded filter edits with the complete candidate", async () => {
    const filters = [
      {
        originalName: "status_filter",
        name: "status_filter",
        field: "status",
        operators: ["eq", "in"],
        label: "Status",
        description: "",
      },
    ];
    expect((await POST(request({ ...body, filters }), params)).status).toBe(200);
    expect(mocks.validate.mock.calls[0]?.[6]).toEqual(filters);
  });
  it("reads a staged model past the limit for small bodies", async () => {
    const against = { datasets: [], notes: "x".repeat(MAX_JSON_BODY_BYTES) };
    // 422 from the model's own checks, not 400 for a body that wasn't read.
    expect((await POST(request({ ...body, against }), params)).status).toBe(422);
  });
  it("rejects unsupported dimension keys before validation", async () => {
    expect(
      (
        await POST(
          request({ ...body, dimensions: [{ ...dimensions[0]!, sql: "SELECT secret" }] }),
          params,
        )
      ).status,
    ).toBe(400);
    expect(mocks.validate).not.toHaveBeenCalled();
  });
  it("refuses a malformed staged proposal instead of failing on it", async () => {
    const response = await POST(request({ ...body, against: { datasets: [null] } }), params);
    expect(response.status).toBe(422);
    expect((await response.json()).issues.length).toBeGreaterThan(0);
    expect(mocks.validate).not.toHaveBeenCalled();
  });
});
