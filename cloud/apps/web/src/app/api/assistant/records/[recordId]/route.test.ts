import { describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ editor: false }));

const ID = "7d0c2c1e-3b8a-4f6e-9a51-2c4d6e8f0a1b";

vi.mock("@/lib/chat-record/access", async () => {
  const { z } = await import("zod");
  const auth = async () => ({
    reader: { projectId: "project", userId: "user" },
    editor: mocks.editor,
  });
  return {
    recordIdSchema: z.string().uuid(),
    authorizeRecordRequest: auth,
    scopeToRecord: auth,
    notFound: () => Response.json({}, { status: 404 }),
  };
});
vi.mock("@/lib/chat-record/store", () => ({
  readRecord: async () => ({
    id: "record",
    events: [
      { kind: "resolver", body: { resolution: { phrases: [{ candidates: [{ score: 94 }] }] } } },
      // A dataset's own column may be called "score": only the resolver's is left out.
      { kind: "query.attempt", body: { query: { measures: ["score"] }, score: 1 } },
    ],
  }),
}));
vi.mock("@/lib/semantic-draft/request", () => ({
  json: (body: unknown, status = 200) => Response.json(body, { status }),
}));

import { GET } from "./route";

const events = async () => {
  const response = await GET(new Request("https://cloud.test/"), {
    params: Promise.resolve({ recordId: ID }),
  });
  return (await response.json()).record.events;
};

describe("a turn's record by its id", () => {
  it("has match scores for Editors only", async () => {
    mocks.editor = true;
    expect((await events())[0].body.resolution.phrases[0].candidates).toEqual([{ score: 94 }]);
    mocks.editor = false;
    const [resolver, attempt] = await events();
    expect(resolver.body.resolution.phrases[0].candidates).toEqual([{}]);
    expect(attempt.body).toEqual({ query: { measures: ["score"] }, score: 1 });
  });
});
