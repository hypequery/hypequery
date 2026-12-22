import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  isSameOriginRequest: vi.fn(),
  getOrganizationRequestContext: vi.fn(),
  getDefaultDeploymentTarget: vi.fn(),
  createUploads: vi.fn(),
  listUploads: vi.fn(),
  completeUpload: vi.fn(),
  deleteUpload: vi.fn(),
  retryUploadAsText: vi.fn(),
}));

vi.mock("@/lib/http/same-origin", () => ({ isSameOriginRequest: mocks.isSameOriginRequest }));
vi.mock("@/lib/organizations/request-context", () => ({
  getOrganizationRequestContext: mocks.getOrganizationRequestContext,
}));
vi.mock("@/lib/projects/provisioning", () => ({
  getDefaultDeploymentTarget: mocks.getDefaultDeploymentTarget,
}));
vi.mock("@/lib/uploads/service", () => ({
  createUploads: mocks.createUploads,
  listUploads: mocks.listUploads,
  completeUpload: mocks.completeUpload,
  deleteUpload: mocks.deleteUpload,
  retryUploadAsText: mocks.retryUploadAsText,
}));

import { GET, POST } from "./route";
import { DELETE } from "./[id]/route";
import { POST as COMPLETE } from "./[id]/complete/route";
import { POST as RETRY } from "./[id]/retry/route";

const ID = "6f1c2b3a-1111-4222-8333-444455556666";
const ORIGIN = "https://cloud.hypequery.com";
const params = (id = ID) => ({ params: Promise.resolve({ id }) });

function request(path: string, method: string, body?: unknown) {
  return new Request(`${ORIGIN}${path}`, {
    method,
    headers: { origin: ORIGIN, "content-type": "application/json" },
    ...(body === undefined ? {} : { body: typeof body === "string" ? body : JSON.stringify(body) }),
  });
}

const failed = (httpStatus: number, code: string) => ({
  status: "failed",
  httpStatus,
  code,
  message: `${code} message`,
});

beforeEach(() => {
  vi.clearAllMocks();
  mocks.isSameOriginRequest.mockReturnValue(true);
  mocks.getOrganizationRequestContext.mockResolvedValue({
    organization: { id: "org-1" },
    membership: { role: "owner" },
    session: { user: { id: "user-1", email: "a@example.com" } },
  });
  mocks.getDefaultDeploymentTarget.mockResolvedValue({ project: { id: "project-1" } });
});

const mutations: [string, () => Promise<Response>][] = [
  ["POST /api/uploads", () => POST(request("/api/uploads", "POST", { files: [] }))],
  ["DELETE /api/uploads/:id", () => DELETE(request(`/api/uploads/${ID}`, "DELETE"), params())],
  [
    "POST /api/uploads/:id/complete",
    () => COMPLETE(request(`/api/uploads/${ID}/complete`, "POST"), params()),
  ],
  [
    "POST /api/uploads/:id/retry",
    () => RETRY(request(`/api/uploads/${ID}/retry`, "POST"), params()),
  ],
];

describe.each(mutations)("%s", (_name, call) => {
  it("refuses a cross-origin request", async () => {
    mocks.isSameOriginRequest.mockReturnValue(false);
    expect((await call()).status).toBe(403);
  });

  it("needs a signed-in member", async () => {
    mocks.getOrganizationRequestContext.mockResolvedValue(null);
    expect((await call()).status).toBe(401);
  });

  it("needs connection:manage", async () => {
    mocks.getOrganizationRequestContext.mockResolvedValue({
      organization: { id: "org-1" },
      membership: { role: "member" },
      session: { user: { id: "user-1", email: "a@example.com" } },
    });
    expect((await call()).status).toBe(403);
  });

  it("needs a project", async () => {
    mocks.getDefaultDeploymentTarget.mockResolvedValue(null);
    expect((await call()).status).toBe(409);
  });
});

describe("GET /api/uploads", () => {
  it("lists the selected project's uploads for any member", async () => {
    mocks.getOrganizationRequestContext.mockResolvedValue({
      organization: { id: "org-1" },
      membership: { role: "member" },
      session: { user: { id: "user-1", email: "a@example.com" } },
    });
    mocks.listUploads.mockResolvedValue({ uploads: [], connected: false });
    const response = await GET(new Request(`${ORIGIN}/api/uploads`));
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(mocks.listUploads.mock.calls[0]![0]).toMatchObject({
      organizationId: "org-1",
      target: { project: { id: "project-1" } },
    });
  });

  it("needs a signed-in member", async () => {
    mocks.getOrganizationRequestContext.mockResolvedValue(null);
    expect((await GET(new Request(`${ORIGIN}/api/uploads`))).status).toBe(401);
  });

  it("hides internal errors", async () => {
    mocks.listUploads.mockRejectedValue(new Error("postgres://secret"));
    vi.spyOn(console, "error").mockImplementation(() => {});
    const response = await GET(new Request(`${ORIGIN}/api/uploads`));
    expect(response.status).toBe(500);
    expect(await response.text()).not.toContain("secret");
  });
});

describe("POST /api/uploads", () => {
  it("refuses a malformed body", async () => {
    expect((await POST(request("/api/uploads", "POST", "{"))).status).toBe(400);
    expect((await POST(request("/api/uploads", "POST", { files: [] }))).status).toBe(400);
    expect(
      (await POST(request("/api/uploads", "POST", { files: [{ name: "a.csv", size: 1, x: 1 }] })))
        .status,
    ).toBe(400);
    expect(mocks.createUploads).not.toHaveBeenCalled();
  });

  it("returns presigned POSTs", async () => {
    mocks.createUploads.mockResolvedValue({
      status: "created",
      uploads: [{ id: ID, filename: "a.csv", post: { url: "u", fields: {}, expiresAt: "t" } }],
    });
    const response = await POST(
      request("/api/uploads", "POST", { files: [{ name: "a.csv", size: 1 }] }),
    );
    expect(response.status).toBe(201);
    expect((await response.json()).uploads[0].id).toBe(ID);
  });

  it.each([
    [400, "too-many-files"],
    [409, "table-limit"],
    [413, "file-too-large"],
    [429, "daily-quota"],
    [503, "uploads-disabled"],
  ])("answers %i for %s", async (status, code) => {
    mocks.createUploads.mockResolvedValue(failed(status, code));
    const response = await POST(
      request("/api/uploads", "POST", { files: [{ name: "a.csv", size: 1 }] }),
    );
    expect(response.status).toBe(status);
    expect(await response.json()).toEqual({ error: `${code} message`, code });
  });
});

describe("one upload's routes", () => {
  it("answers 404 for an ID that isn't a UUID, before any lookup", async () => {
    expect((await DELETE(request("/api/uploads/x", "DELETE"), params("x"))).status).toBe(404);
    expect((await COMPLETE(request("/api/uploads/x", "POST"), params("x"))).status).toBe(404);
    expect((await RETRY(request("/api/uploads/x", "POST"), params("x"))).status).toBe(404);
    expect(mocks.getOrganizationRequestContext).not.toHaveBeenCalled();
  });

  it("passes the member's own project, so another project's upload is not found", async () => {
    mocks.deleteUpload.mockResolvedValue(failed(404, "not-found"));
    const response = await DELETE(request(`/api/uploads/${ID}`, "DELETE"), params());
    expect(response.status).toBe(404);
    expect(mocks.deleteUpload.mock.calls[0]![0].target.project.id).toBe("project-1");
  });

  it("deletes, completes and retries", async () => {
    mocks.deleteUpload.mockResolvedValue({ status: "ok" });
    mocks.completeUpload.mockResolvedValue({ status: "ok", upload: { id: ID } });
    mocks.retryUploadAsText.mockResolvedValue({ status: "ok", upload: { id: ID } });
    expect((await DELETE(request(`/api/uploads/${ID}`, "DELETE"), params())).status).toBe(200);
    expect((await COMPLETE(request(`/api/uploads/${ID}/complete`, "POST"), params())).status).toBe(
      200,
    );
    expect((await RETRY(request(`/api/uploads/${ID}/retry`, "POST"), params())).status).toBe(200);
  });

  it("maps conflicts", async () => {
    mocks.retryUploadAsText.mockResolvedValue(failed(409, "not-retryable"));
    mocks.deleteUpload.mockResolvedValue(failed(409, "loading"));
    expect((await RETRY(request(`/api/uploads/${ID}/retry`, "POST"), params())).status).toBe(409);
    expect((await DELETE(request(`/api/uploads/${ID}`, "DELETE"), params())).status).toBe(409);
  });
});
