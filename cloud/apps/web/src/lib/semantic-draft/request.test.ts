import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ context: vi.fn(), target: vi.fn() }));
vi.mock("@/lib/http/same-origin", () => ({ isSameOriginRequest: () => true }));
vi.mock("@/lib/clickhouse/test-connection", () => ({
  ClickHouseConnectionError: class extends Error {},
}));
vi.mock("./draft/store", () => ({
  SemanticDraftNotFoundError: class extends Error {},
  SemanticDraftConflictError: class extends Error {},
  SemanticDraftConnectionError: class extends Error {},
  SemanticDraftReadOnlyError: class extends Error {},
}));
vi.mock("@/lib/organizations/request-context", () => ({
  getOrganizationRequestContext: mocks.context,
}));
vi.mock("@/lib/projects/provisioning", () => ({ getDefaultDeploymentTarget: mocks.target }));

import { authorizeSemanticDraftRequest } from "./request";

const DRAFT = "6f1c2a4e-0b7d-4c8e-9a3f-1d2e3f4a5b6c";
const as = (role: string) =>
  mocks.context.mockResolvedValue({
    organization: { id: "org" },
    membership: { role },
    session: { user: { id: "u1" } },
  });
const request = (draft?: string) =>
  new Request("https://cloud.test/api/semantic-draft/chat", {
    method: "POST",
    headers: draft ? { "x-hypequery-draft-id": draft } : {},
  });

describe("who may use the chat routes", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.target.mockResolvedValue({ project: { id: "p1" } });
  });

  it("lets an Analyst use Production's chat, never a draft's", async () => {
    as("analyst");
    const production = await authorizeSemanticDraftRequest(request(), true, "chat:ask");
    expect(production.response).toBeUndefined();
    const draft = await authorizeSemanticDraftRequest(request(DRAFT), true, "chat:ask");
    expect(draft.response?.status).toBe(403);
  });

  it("keeps the model's own routes with editors", async () => {
    as("analyst");
    expect((await authorizeSemanticDraftRequest(request(), true)).response?.status).toBe(403);
    as("member");
    expect((await authorizeSemanticDraftRequest(request(DRAFT), true)).response).toBeUndefined();
    expect(
      (await authorizeSemanticDraftRequest(request(DRAFT), true, "chat:ask")).response,
    ).toBeUndefined();
  });

  it("refuses a role without chat", async () => {
    as("viewer");
    const outcome = await authorizeSemanticDraftRequest(request(), false, "chat:ask");
    expect(outcome.response?.status).toBe(403);
  });
});
