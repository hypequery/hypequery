import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getOrganizationRequestContext: vi.fn(),
  isSameOriginRequest: vi.fn(),
  result: vi.fn(),
  seesDraftDatasets: vi.fn(),
}));
vi.mock("@/lib/deployments/draft-resource", async (original) => ({
  ...(await original<object>()),
  seesDraftDatasets: mocks.seesDraftDatasets,
}));

// Every query-builder call returns the builder; awaiting it yields `result()`.
vi.mock("@/db", () => {
  const builder: Record<string, unknown> = new Proxy(
    {},
    {
      get: (_target, key) =>
        key === "then"
          ? (resolve: (value: unknown) => void, reject: (reason: unknown) => void) =>
              Promise.resolve().then(mocks.result).then(resolve, reject)
          : () => builder,
    },
  );
  return { db: builder };
});
vi.mock("@/lib/control-plane/postgres", () => ({}));
vi.mock("@/lib/http/same-origin", () => ({ isSameOriginRequest: mocks.isSameOriginRequest }));
vi.mock("@/lib/organizations/request-context", () => ({
  getOrganizationRequestContext: mocks.getOrganizationRequestContext,
}));

import { DELETE, PATCH } from "./route";

/** The draft facts `draftManagementRefusal` reads before a rename or delete. */
const facts = (overrides: Record<string, unknown> = {}) => [
  {
    source: "chat",
    archivedAt: null,
    workingArchivedAt: null,
    createdByUserId: "user-id",
    latestReleaseIdentity: "a".repeat(64),
    currentRevision: "r".repeat(64),
    currentReleaseIdentity: "b".repeat(64),
    ...overrides,
  },
];

const params = { params: Promise.resolve({ draftId: "11111111-1111-4111-8111-111111111111" }) };

function patch(body: unknown) {
  return PATCH(
    new Request("https://cloud.hypequery.com/api/drafts/x", {
      method: "PATCH",
      headers: { "Content-Type": "application/json", Origin: "https://cloud.hypequery.com" },
      body: JSON.stringify(body),
    }),
    params,
  );
}

describe("draft rename and delete routes", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.seesDraftDatasets.mockResolvedValue(true);
    mocks.isSameOriginRequest.mockReturnValue(true);
    mocks.getOrganizationRequestContext.mockResolvedValue({
      session: { user: { id: "user-id" } },
      organization: { id: "org" },
      membership: { role: "owner" },
    });
  });

  it("refuses a Developer some of the project's data is closed to, and changes nothing", async () => {
    mocks.seesDraftDatasets.mockResolvedValue(false);
    for (const response of [
      await patch({ name: "New" }),
      await DELETE(new Request("https://cloud.hypequery.com/api/drafts/x"), params),
    ]) {
      expect(response.status).toBe(403);
      expect(await response.text()).toContain("limited to groups");
    }
    expect(mocks.seesDraftDatasets).toHaveBeenCalledWith("org", expect.any(String), "user-id");
    expect(mocks.result).not.toHaveBeenCalled();
  });

  it("renames and returns the unchanged id", async () => {
    mocks.result.mockResolvedValueOnce(facts());
    mocks.result.mockResolvedValue([{ id: "d1", name: "checkout-v3" }]);
    const response = await patch({ name: "checkout-v3" });
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ draft: { id: "d1", name: "checkout-v3" } });
  });

  it("rejects an invalid name, a name clash and an unknown draft", async () => {
    expect((await patch({ name: "Not Valid" })).status).toBe(400);
    mocks.result
      .mockResolvedValueOnce(facts())
      .mockRejectedValueOnce(Object.assign(new Error("dup"), { code: "23505" }));
    expect((await patch({ name: "taken" })).status).toBe(409);
    mocks.result.mockResolvedValue([]);
    expect((await patch({ name: "free" })).status).toBe(404);
  });

  it("refuses what the drafts table hides: the first working copy and renaming an archive", async () => {
    mocks.result.mockResolvedValueOnce(facts({ currentRevision: null }));
    const workingCopy = await patch({ name: "renamed" });
    expect(workingCopy.status).toBe(409);
    expect((await workingCopy.json()).error).toContain("working draft");
    mocks.result.mockResolvedValueOnce(facts({ archivedAt: new Date() }));
    expect((await patch({ name: "renamed" })).status).toBe(409);
    expect(mocks.result).toHaveBeenCalledTimes(2);
  });

  it("refuses to delete a draft whose release is live", async () => {
    mocks.result.mockResolvedValueOnce(facts({ currentReleaseIdentity: "a".repeat(64) }));
    const response = await DELETE(
      new Request("https://cloud.hypequery.com/api/drafts/x", { method: "DELETE" }),
      params,
    );
    expect(response.status).toBe(409);
    expect(mocks.result).toHaveBeenCalledTimes(1);
  });

  it("requires the activate role and a same-origin request", async () => {
    mocks.getOrganizationRequestContext.mockResolvedValue({
      session: { user: { id: "user-id" } },
      organization: { id: "org" },
      membership: { role: "analyst" },
    });
    expect((await patch({ name: "x" })).status).toBe(403);
    mocks.isSameOriginRequest.mockReturnValue(false);
    expect(
      (await DELETE(new Request("https://cloud.hypequery.com/api/drafts/x"), params)).status,
    ).toBe(403);
    expect(mocks.result).not.toHaveBeenCalled();
  });

  it("deletes, and 404s when nothing matched", async () => {
    mocks.result.mockResolvedValueOnce(facts()).mockResolvedValueOnce([{ id: "d1" }]);
    const request = () =>
      new Request("https://cloud.hypequery.com/api/drafts/x", { method: "DELETE" });
    expect((await DELETE(request(), params)).status).toBe(200);
    mocks.result.mockResolvedValue([]);
    expect((await DELETE(request(), params)).status).toBe(404);
  });

  it("answers with an error when the delete fails", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);
    mocks.result.mockRejectedValueOnce(new Error("database is down"));
    const response = await DELETE(
      new Request("https://cloud.hypequery.com/api/drafts/x", { method: "DELETE" }),
      params,
    );
    expect(response.status).toBe(500);
    expect((await response.json()).error).toBe("Could not delete the draft.");
    logged.mockRestore();
  });
});
