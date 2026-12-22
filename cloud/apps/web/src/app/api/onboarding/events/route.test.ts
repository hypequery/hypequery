import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({ context: vi.fn(), record: vi.fn() }));
vi.mock("@/lib/organizations/request-context", () => ({
  getOrganizationRequestContext: mocks.context,
}));
vi.mock("@/lib/onboarding/store", () => ({ recordOnboardingEvent: mocks.record }));
import { POST } from "./route";
const request = (body: unknown, origin = "https://cloud.hypequery.com") =>
  new Request("https://cloud.hypequery.com/api/onboarding/events", {
    method: "POST",
    headers: { origin },
    body: JSON.stringify(body),
  });
describe("onboarding telemetry authorization", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubEnv("BETTER_AUTH_URL", "https://cloud.hypequery.com");
    mocks.context.mockResolvedValue({
      organization: { id: "session-org" },
      membership: { role: "admin" },
    });
  });
  afterEach(() => vi.unstubAllEnvs());
  it("derives scope from the authenticated organization", async () => {
    expect((await POST(request({ step: "model", event: "entered" }))).status).toBe(204);
    expect(mocks.record).toHaveBeenCalledWith("session-org", { step: "model", event: "entered" });
  });
  it("rejects cross-origin, signed-out and analyst requests without writes", async () => {
    expect(
      (await POST(request({ step: "model", event: "entered" }, "https://evil.example"))).status,
    ).toBe(403);
    mocks.context.mockResolvedValue(null);
    expect((await POST(request({ step: "model", event: "entered" }))).status).toBe(401);
    mocks.context.mockResolvedValue({
      organization: { id: "session-org" },
      membership: { role: "analyst" },
    });
    expect((await POST(request({ step: "model", event: "entered" }))).status).toBe(403);
    expect(mocks.record).not.toHaveBeenCalled();
  });
  it("rejects client milestones and cross-org, timestamp and arbitrary-data payloads", async () => {
    for (const body of [
      { step: "answer", event: "completed" },
      { step: "model", event: "completed" },
      { step: "cli", event: "completed" },
      { step: "model", event: "entered", organizationId: "victim" },
      { step: "model", event: "entered", query: "private" },
      { step: "model", event: "entered", at: "yesterday" },
    ])
      expect((await POST(request(body))).status).toBe(400);
    expect(mocks.record).not.toHaveBeenCalled();
  });
  it("refuses a body over the limit", async () => {
    const big = { step: "model", event: "entered", padding: "x".repeat(300) };
    expect((await POST(request(big))).status).toBe(400);
    expect(mocks.record).not.toHaveBeenCalled();
  });
});
