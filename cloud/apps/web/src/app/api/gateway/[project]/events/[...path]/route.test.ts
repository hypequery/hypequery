import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  handleExecuteRequest: vi.fn(),
  readActive: vi.fn(),
  readDraft: vi.fn(),
}));

vi.mock("@/lib/gateway/execute-handler", () => ({
  handleExecuteRequest: mocks.handleExecuteRequest,
}));
vi.mock("@/lib/control-plane/active-contract", () => ({
  readActiveDeploymentContract: mocks.readActive,
}));
vi.mock("@/lib/control-plane/drafts", () => ({ readDraftDeploymentContract: mocks.readDraft }));

import { POST } from "./route";
import { POST as DRAFT_POST } from "../../draft/[draftId]/events/[...path]/route";
import * as routes from "./route";

const request = () =>
  new Request("https://cloud.hypequery.com/api/gateway/acme/events/activity", { method: "POST" });

beforeEach(() => {
  vi.clearAllMocks();
  mocks.handleExecuteRequest.mockResolvedValue(Response.json({ data: [] }));
});

describe("POST /api/gateway/{project}/events/{endpoint} (AN-V3)", () => {
  it("runs the endpoint's dataset through the execute handler as an event operation", async () => {
    const response = await POST(request(), {
      params: Promise.resolve({ project: "acme", path: ["activity"] }),
    });
    expect(response.status).toBe(200);
    expect(mocks.handleExecuteRequest).toHaveBeenCalledWith(expect.any(Request), ["activity"], {
      target: expect.objectContaining({ project: expect.any(String) }),
      readSnapshot: mocks.readActive,
      operation: "events",
    });
  });

  it("answers POST only", () => {
    expect(Object.keys(routes).filter((name) => /^[A-Z]+$/.test(name))).toEqual(["POST"]);
  });

  it("runs a draft's on its saved release, and 404s an unknown draft before auth", async () => {
    mocks.readDraft.mockResolvedValueOnce(null);
    const missing = await DRAFT_POST(request(), {
      params: Promise.resolve({ project: "acme", draftId: "nope", path: ["activity"] }),
    });
    expect(missing.status).toBe(404);
    expect(mocks.handleExecuteRequest).not.toHaveBeenCalled();

    const draft = { target: { project: "acme:draft" }, draftId: "draft-1" };
    mocks.readDraft.mockResolvedValueOnce(draft);
    await DRAFT_POST(request(), {
      params: Promise.resolve({ project: "acme", draftId: "draft-1", path: ["activity"] }),
    });
    expect(mocks.handleExecuteRequest).toHaveBeenCalledWith(
      expect.any(Request),
      ["activity"],
      expect.objectContaining({ draftId: "draft-1", operation: "events" }),
    );
  });
});
