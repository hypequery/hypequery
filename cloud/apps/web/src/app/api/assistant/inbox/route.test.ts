import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  authorize: vi.fn(),
  listInbox: vi.fn(),
  countOpenInbox: vi.fn(),
  closeInboxItem: vi.fn(),
}));
vi.mock("@/lib/semantic-draft/request", () => ({
  authorizeSemanticDraftRequest: mocks.authorize,
  json: (body: unknown, status = 200) => Response.json(body, { status }),
}));
vi.mock("@/lib/control-plane/active-contract", () => ({
  readActiveDeploymentContract: async () => ({
    deployment: {
      datasets: [{ name: "orders", measures: [{ name: "bookings", label: "Bookings" }] }],
    },
  }),
}));
vi.mock("@/lib/assistant/inbox", () => ({
  listInbox: mocks.listInbox,
  countOpenInbox: mocks.countOpenInbox,
  closeInboxItem: mocks.closeInboxItem,
}));

import { GET, PATCH } from "./route";

const URL_ = "https://cloud.hypequery.com/api/assistant/inbox";
const ID = "3f1d9c2e-5b4a-4c8d-9e7f-1a2b3c4d5e6f";
const DRAFT = "9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d";
const patch = (body: unknown) =>
  new Request(URL_, {
    method: "PATCH",
    headers: { "content-type": "application/json", origin: "https://cloud.hypequery.com" },
    body: JSON.stringify(body),
  });

describe("inbox route", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.authorize.mockResolvedValue({ target: { project: { id: "project-id" } }, userId: "u" });
  });

  it("lists open items, or the closed ones, for Developers and Admins only", async () => {
    mocks.listInbox.mockResolvedValue([{ id: ID }]);
    const sent = new Request(URL_);
    expect(await (await GET(sent)).json()).toEqual({ items: [{ id: ID }] });
    expect(mocks.authorize).toHaveBeenCalledWith(sent, false, "deployment:publish");
    expect(mocks.listInbox).toHaveBeenLastCalledWith("project-id", "open", expect.any(Function));
    // Steps are labelled as the live data model labels them.
    expect(mocks.listInbox.mock.calls[0]![2]("orders", "bookings")).toBe("Bookings");
    await GET(new Request(`${URL_}?status=closed`));
    expect(mocks.listInbox).toHaveBeenLastCalledWith("project-id", "closed", expect.any(Function));
  });

  it("counts the open items for the link", async () => {
    mocks.countOpenInbox.mockResolvedValue(4);
    const response = await GET(new Request(`${URL_}?count=open`));
    expect(await response.json()).toEqual({ open: 4 });
    expect(mocks.countOpenInbox).toHaveBeenCalledWith("project-id");
    expect(mocks.listInbox).not.toHaveBeenCalled();
  });

  it("closes a request, or a feedback item by hand or into the draft started from it", async () => {
    mocks.closeInboxItem.mockResolvedValue(true);
    const sent = patch({ source: "request", id: ID, action: "dismissed" });
    expect(await (await PATCH(sent)).json()).toEqual({ closed: true });
    expect(mocks.authorize).toHaveBeenCalledWith(sent, true, "deployment:publish");
    expect(mocks.closeInboxItem).toHaveBeenLastCalledWith({
      source: "request",
      id: ID,
      action: "dismissed",
      projectId: "project-id",
      userId: "u",
    });
    await PATCH(patch({ source: "feedback", id: ID, action: "noChange" }));
    expect(mocks.closeInboxItem).toHaveBeenLastCalledWith(
      expect.objectContaining({ source: "feedback", action: "noChange" }),
    );
    await PATCH(patch({ source: "feedback", id: ID, action: "drafted", draftId: DRAFT }));
    expect(mocks.closeInboxItem).toHaveBeenLastCalledWith(
      expect.objectContaining({ source: "feedback", action: "drafted", draftId: DRAFT }),
    );
  });

  it("is 404 for an item that is no longer open in the project", async () => {
    mocks.closeInboxItem.mockResolvedValue(false);
    const response = await PATCH(patch({ source: "feedback", id: ID, action: "dismissed" }));
    expect(response.status).toBe(404);
  });

  it("refuses a malformed close", async () => {
    for (const body of [
      { source: "feedback", id: "nope", action: "dismissed" },
      { source: "request", id: ID, action: "noChange" },
      // A feedback item goes into a draft only with that draft.
      { source: "feedback", id: ID, action: "drafted" },
      { source: "request", id: ID, action: "drafted", draftId: DRAFT },
      { source: "feedback", id: ID, action: "dismissed", extra: 1 },
      { source: "thread", id: ID, action: "dismissed" },
    ])
      expect((await PATCH(patch(body))).status).toBe(400);
    expect(mocks.closeInboxItem).not.toHaveBeenCalled();
  });

  it("passes on the refusal for an Analyst or a cross-origin request", async () => {
    mocks.authorize.mockResolvedValue({ response: Response.json({}, { status: 403 }) });
    expect((await GET(new Request(`${URL_}?count=open`))).status).toBe(403);
    expect((await PATCH(patch({ source: "request", id: ID, action: "dismissed" }))).status).toBe(
      403,
    );
    expect(mocks.countOpenInbox).not.toHaveBeenCalled();
    expect(mocks.closeInboxItem).not.toHaveBeenCalled();
  });

  it("is 500 when the store fails", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    mocks.listInbox.mockRejectedValue(new Error("down"));
    expect((await GET(new Request(URL_))).status).toBe(500);
    mocks.closeInboxItem.mockRejectedValue(new Error("down"));
    expect((await PATCH(patch({ source: "request", id: ID, action: "drafted" }))).status).toBe(500);
  });
});
