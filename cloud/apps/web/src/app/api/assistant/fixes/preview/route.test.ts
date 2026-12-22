import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ run: vi.fn(), append: vi.fn(async () => 1) }));

vi.mock("@/lib/chat-record/access", async () => {
  const { z } = await import("zod");
  const auth = {
    reader: { projectId: "project", userId: "user" },
    editor: true,
    auth: { target: { target: {} } },
  };
  return {
    answerIdSchema: z.string(),
    authorizeRecordRequest: async () => auth,
    scopeToRecord: async () => auth,
    notFound: () => Response.json({ error: "Trace not found." }, { status: 404 }),
  };
});
vi.mock("@/lib/chat-record/store", () => ({
  readRecordByAnswer: async () => ({
    id: "record",
    events: [
      {
        kind: "answer",
        answerId: "answer",
        body: { dataset: "orders", query: { measures: ["revenue"] } },
      },
    ],
  }),
  appendOutcomeEvent: mocks.append,
}));
vi.mock("@/lib/chat-record/feedback", () => ({ advanceCorrection: async () => undefined }));
vi.mock("@/lib/analyses/member-query", () => ({ memberRunQuery: () => mocks.run }));

vi.mock("@/lib/semantic-draft/request", () => ({
  json: (body: unknown, status = 200) => Response.json(body, { status }),
}));

import { POST } from "./route";

const preview = () =>
  POST(
    new Request("http://localhost:3000/api/assistant/fixes/preview", {
      method: "POST",
      body: JSON.stringify({
        answerId: "answer",
        partId: "measure:revenue",
        fix: {
          target: "field-metadata",
          dataset: "orders",
          field: "net_revenue",
          synonyms: ["revenue"],
        },
      }),
    }),
  );

describe("previewing a fix", () => {
  beforeEach(() => {
    mocks.run.mockReset();
  });

  it("passes the gateway's reason on as it is written", async () => {
    mocks.run.mockResolvedValue({ ok: false, status: 429, message: "Too many queries." });
    const response = await preview();
    expect(response.status).toBe(502);
    expect(await response.json()).toEqual({
      error: "The preview could not run: Too many queries.",
    });
    expect(mocks.append).not.toHaveBeenCalled();
  });
});
