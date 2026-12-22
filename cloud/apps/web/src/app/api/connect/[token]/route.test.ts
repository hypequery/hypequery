import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  session: vi.fn(),
  authorize: vi.fn(),
  consume: vi.fn(),
  release: vi.fn(),
  save: vi.fn(),
  read: vi.fn(),
}));

vi.mock("@/auth", () => ({ auth: { api: { getSession: mocks.session } } }));
vi.mock("@/lib/clickhouse/connection-link-access", () => ({
  authorizeConnectionLink: mocks.authorize,
}));
vi.mock("@/lib/clickhouse/connection-links", () => ({
  consumeConnectionLink: mocks.consume,
  releaseConnectionLink: mocks.release,
}));
vi.mock("@/lib/project-connection/connection-service", () => ({
  readProjectConnection: mocks.read,
  saveProjectConnection: mocks.save,
}));
vi.mock("@/lib/http/same-origin", () => ({ isSameOriginRequest: () => true }));

import { GET, POST } from "./route";

const token = `hqcl_${"a".repeat(43)}`;
const params = { params: Promise.resolve({ token }) };
const target = { project: { id: "project-id" } };
const details = {
  host: "https://ch.example.com:8443",
  database: "analytics",
  username: "reader",
  password: "s3cret",
};
const post = () =>
  POST(
    new Request(`https://cloud.hypequery.com/api/connect/${token}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(details),
    }),
    params,
  );

describe("connection link route", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.consume.mockResolvedValue(true);
    mocks.release.mockResolvedValue(undefined);
    mocks.session.mockResolvedValue({ user: { id: "user-id" } });
    mocks.authorize.mockResolvedValue({
      status: "ok",
      link: { organizationId: "org", projectId: "project-id" },
      organizationName: "Acme",
      target,
    });
  });

  it("needs the member signed in, and the link valid and theirs", async () => {
    mocks.session.mockResolvedValue(null);
    expect((await GET(new Request("https://cloud.hypequery.com"), params)).status).toBe(401);
    mocks.session.mockResolvedValue({ user: { id: "user-id" } });
    mocks.authorize.mockResolvedValue({ status: "invalid" });
    expect((await post()).status).toBe(410);
    mocks.authorize.mockResolvedValue({ status: "forbidden" });
    expect((await post()).status).toBe(403);
    expect(mocks.save).not.toHaveBeenCalled();
  });

  it("saves to the link's project, releasing the link when the save fails", async () => {
    mocks.save.mockResolvedValue({
      status: "connection-failed",
      kind: "access",
      message: "Wrong password.",
    });
    expect((await post()).status).toBe(502);
    const [, , claimedAt] = mocks.consume.mock.calls[0] as [string, string, Date];
    expect(mocks.release).toHaveBeenCalledWith(token, "user-id", claimedAt);

    vi.clearAllMocks();
    mocks.consume.mockResolvedValue(true);
    mocks.save.mockResolvedValue({ status: "saved", connection: { host: details.host } });
    expect((await post()).status).toBe(200);
    expect(mocks.save).toHaveBeenLastCalledWith(
      { organizationId: "org", userId: "user-id", target },
      expect.objectContaining({ username: "reader" }),
    );
    expect(mocks.consume).toHaveBeenCalledWith(token, "user-id", expect.any(Date));
    expect(mocks.release).not.toHaveBeenCalled();
  });

  it("claims the link before saving, so a concurrent second save is refused", async () => {
    mocks.consume.mockResolvedValue(false);
    expect((await post()).status).toBe(410);
    expect(mocks.save).not.toHaveBeenCalled();
    expect(mocks.release).not.toHaveBeenCalled();
  });
});
