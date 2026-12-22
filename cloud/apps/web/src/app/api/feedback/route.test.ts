import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  context: vi.fn(),
  target: vi.fn(),
  environment: vi.fn(() => ({ betaFeedbackEnabled: true })),
}));
vi.mock("@/lib/organizations/request-context", () => ({
  getOrganizationRequestContext: mocks.context,
}));
vi.mock("@/lib/projects/provisioning", () => ({
  getDefaultDeploymentTarget: mocks.target,
}));
vi.mock("@/lib/config/server-environment", () => ({ serverEnvironment: mocks.environment }));

import {
  cloudFeedbackRecorder,
  cloudFeedbackRelease,
  feedbackBuild,
  feedbackRoute,
  POST,
} from "./route";

function request(
  body: unknown,
  options: { origin?: string; referer?: string; userAgent?: string } = {},
) {
  return new Request("https://cloud.hypequery.com/api/feedback", {
    method: "POST",
    headers: {
      origin: options.origin ?? "https://cloud.hypequery.com",
      referer: options.referer ?? "https://cloud.hypequery.com/logs/private-request-id?token=nope",
      "user-agent": options.userAgent ?? "Browser/1.0",
      "content-type": "application/json",
    },
    body: JSON.stringify(body),
  });
}

const record = vi.spyOn(cloudFeedbackRecorder, "record");
const currentRelease = vi.spyOn(cloudFeedbackRelease, "current");

describe("the app's feedback route", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubEnv("BETTER_AUTH_URL", "https://cloud.hypequery.com");
    vi.stubEnv("VERCEL_GIT_COMMIT_SHA", "build-abc");
    mocks.context.mockResolvedValue({
      session: { user: { id: "user-1" } },
      organization: { id: "org-1" },
      membership: { role: "analyst" },
    });
    mocks.target.mockResolvedValue({
      project: { id: "project-1", currentRevision: "activation-2" },
      target: { project: "acme:analytics", environment: "production" },
    });
    mocks.environment.mockReturnValue({ betaFeedbackEnabled: true });
    currentRelease.mockResolvedValue("release-2");
    record.mockResolvedValue({ ok: true, id: "feedback-1" });
  });

  afterEach(() => vi.unstubAllEnvs());

  it("derives identity, project and safe technical context on the server", async () => {
    const response = await POST(
      request({
        kind: "bug",
        summary: "The button did nothing",
        details: "It failed twice",
        blocked: true,
        context: { viewport: "small" },
      }),
    );
    expect(response.status).toBe(201);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    await expect(response.json()).resolves.toEqual({ id: "feedback-1", received: true });
    expect(record).toHaveBeenCalledWith(
      expect.objectContaining({
        reporter: {
          kind: "member",
          userId: "user-1",
          organizationId: "org-1",
          projectId: "project-1",
        },
        surface: "cloud_ui",
        report: expect.objectContaining({ kind: "bug", severity: "high" }),
        context: {
          route: "/logs/:requestId",
          viewport: "small",
          build: "build-abc",
          releaseIdentity: "release-2",
        },
        userAgent: "Browser/1.0",
      }),
    );
  });

  it("rejects cross-origin, signed-out and unauthorized requests before recording", async () => {
    expect(
      (await POST(request({ kind: "bug", summary: "x" }, { origin: "https://evil.test" }))).status,
    ).toBe(403);
    mocks.context.mockResolvedValueOnce(null);
    expect((await POST(request({ kind: "bug", summary: "x" }))).status).toBe(401);
    mocks.context.mockResolvedValueOnce({
      session: { user: { id: "user-1" } },
      organization: { id: "org-1" },
      membership: { role: "unknown" },
    });
    expect((await POST(request({ kind: "bug", summary: "x" }))).status).toBe(403);
    expect(record).not.toHaveBeenCalled();
  });

  it("returns not found without authenticating when the beta feedback kill switch is off", async () => {
    mocks.environment.mockReturnValueOnce({ betaFeedbackEnabled: false });
    expect((await POST(request({ kind: "bug", summary: "x" }))).status).toBe(404);
    expect(mocks.context).not.toHaveBeenCalled();
    expect(record).not.toHaveBeenCalled();
  });

  it("strictly refuses identity, arbitrary context and unsupported fields", async () => {
    for (const body of [
      { kind: "bug", summary: "x", organizationId: "victim" },
      { kind: "bug", summary: "x", projectId: "victim" },
      { kind: "bug", summary: "x", userId: "victim" },
      { kind: "bug", summary: "x", context: { viewport: "small", console: "private" } },
      { kind: "bug", summary: "x", context: { viewport: "phone" } },
    ]) {
      expect((await POST(request(body))).status).toBe(400);
    }
    expect(record).not.toHaveBeenCalled();
  });

  it("maps the shared limiter refusal without leaking its key", async () => {
    record.mockResolvedValue({ ok: false, reason: "rate-limited", retryAfterSeconds: 30 });
    const response = await POST(request({ kind: "other", summary: "Again" }));
    expect(response.status).toBe(429);
    expect(response.headers.get("Retry-After")).toBe("30");
    await expect(response.json()).resolves.toEqual({
      error: "Too many feedback reports. Try again shortly.",
    });
  });

  it("refuses a declared or streamed oversized body before parsing or recording", async () => {
    const declared = request({ kind: "bug", summary: "x" });
    declared.headers.set("content-length", "32001");
    expect((await POST(declared)).status).toBe(413);

    const streamed = new Request("https://cloud.hypequery.com/api/feedback", {
      method: "POST",
      headers: { origin: "https://cloud.hypequery.com" },
      body: new ReadableStream({
        start(controller) {
          controller.enqueue(new TextEncoder().encode("x".repeat(32_001)));
          controller.close();
        },
      }),
      duplex: "half",
    } as RequestInit & { duplex: "half" });
    expect((await POST(streamed)).status).toBe(413);
    expect(record).not.toHaveBeenCalled();
  });

  it("accepts the longest report the form allows, in any script", async () => {
    // 4,000 CJK characters are 12,000 bytes of UTF-8: over the old 8 KB cap.
    const response = await POST(
      request({ kind: "bug", summary: "概".repeat(300), details: "説".repeat(4000) }),
    );
    expect(response.status).toBe(201);
    expect(record).toHaveBeenCalledTimes(1);
  });
});

describe("feedbackBuild", () => {
  it("reads the build from whichever platform set it", () => {
    expect(feedbackBuild({ VERCEL_GIT_COMMIT_SHA: "abc123" })).toBe("abc123");
    // Cloud Run: no VERCEL_* variables; the release sets service.version.
    expect(
      feedbackBuild({
        OTEL_RESOURCE_ATTRIBUTES:
          "service.version=fc5e54cd6ebb,deployment.environment.name=production",
        K_REVISION: "hypequery-web-00007-t2j",
      }),
    ).toBe("fc5e54cd6ebb");
    expect(feedbackBuild({ K_REVISION: "hypequery-web-00007-t2j" })).toBe(
      "hypequery-web-00007-t2j",
    );
    expect(feedbackBuild({})).toBeUndefined();
    expect(feedbackBuild({ K_REVISION: "r".repeat(80) })).toHaveLength(64);
  });
});

describe("feedbackRoute", () => {
  beforeEach(() => vi.stubEnv("BETTER_AUTH_URL", "https://cloud.hypequery.com"));
  afterEach(() => vi.unstubAllEnvs());

  it("keeps only a same-origin path and templates identifiers", () => {
    expect(
      feedbackRoute(request({}, { referer: "https://cloud.hypequery.com/logs/secret?q=row" })),
    ).toBe("/logs/:requestId");
    expect(
      feedbackRoute(
        request({}, { referer: "https://cloud.hypequery.com/settings/customers/northwind" }),
      ),
    ).toBe("/settings/customers/:tenantId");
    // The static pages beside a customer's own page aren't customers.
    for (const page of ["limits", "mcp", "permission-sets", "setup"]) {
      expect(
        feedbackRoute(
          request({}, { referer: `https://cloud.hypequery.com/settings/customers/${page}` }),
        ),
      ).toBe(`/settings/customers/${page}`);
    }
    expect(
      feedbackRoute(
        request({}, { referer: "https://cloud.hypequery.com/settings/customers/setup-co/keys" }),
      ),
    ).toBe("/settings/customers/:tenantId/keys");
    // Any UUID version, v7 included.
    expect(
      feedbackRoute(
        request(
          {},
          { referer: "https://cloud.hypequery.com/apis/019a2f6e-7c1b-7d3a-b1c2-0123456789ab" },
        ),
      ),
    ).toBe("/apis/:id");
    expect(
      feedbackRoute(
        request({}, { referer: "https://cloud.hypequery.com/dashboards/dashboard-secret" }),
      ),
    ).toBe("/dashboards/:dashboardId");
    expect(
      feedbackRoute(
        request({}, { referer: "https://cloud.hypequery.com/chat/trace/answer-secret" }),
      ),
    ).toBe("/chat/trace/:answerId");
    expect(
      feedbackRoute(
        request({}, { referer: "https://cloud.hypequery.com/deployments/versions/v12" }),
      ),
    ).toBe("/deployments/versions/:version");
    expect(
      feedbackRoute(request({}, { referer: "https://evil.test/logs/secret" })),
    ).toBeUndefined();
  });
});
