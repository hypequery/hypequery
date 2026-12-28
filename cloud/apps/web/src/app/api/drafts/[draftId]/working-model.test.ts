import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ auth: vi.fn(), load: vi.fn() }));
vi.mock("@/db", () => ({ db: {} }));
vi.mock("@/lib/control-plane/postgres", () => ({}));
vi.mock("@/lib/deployments/draft-resource", () => ({ authorizeDraftResource: mocks.auth }));
vi.mock("@/lib/deployments/draft-admin-service", () => ({}));
vi.mock("@/lib/organizations/request-context", () => ({}));
vi.mock("@/lib/semantic-draft/draft/store", () => ({ loadOrCreateDraft: mocks.load }));

import { MAX_JSON_BODY_BYTES, MAX_MODEL_BODY_BYTES } from "@/lib/http/bounded-body";
import { PUT } from "./route";

const put = (bytes: number) =>
  PUT(
    new Request("https://cloud.hypequery.com/api/drafts/x", {
      method: "PUT",
      body: JSON.stringify({ contract: { notes: "x".repeat(bytes) }, expectedRevision: 1 }),
    }),
    { params: Promise.resolve({ draftId: "11111111-1111-4111-8111-111111111111" }) },
  );

describe("saving a whole working model", () => {
  beforeEach(() => {
    mocks.auth.mockResolvedValue({ target: { project: { id: "p" } }, userId: "u", named: {} });
    mocks.load.mockResolvedValue({ revision: 2, archived: false });
  });

  it("reads any model that can be deployed, and nothing larger", async () => {
    // Read in full, then refused for its old revision.
    expect((await put(MAX_JSON_BODY_BYTES)).status).toBe(409);
    expect((await put(MAX_MODEL_BODY_BYTES)).status).toBe(400);
  });
});
