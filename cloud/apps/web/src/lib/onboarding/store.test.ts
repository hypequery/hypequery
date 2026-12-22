import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({ after: vi.fn(), select: vi.fn(), capture: vi.fn() }));
vi.mock("next/server", () => ({ after: mocks.after }));
vi.mock("@/db", () => ({ db: { select: mocks.select } }));
vi.mock("./posthog", async (original) => ({
  ...(await original<typeof import("./posthog")>()),
  capturePostHogEvents: mocks.capture,
}));
import { recordOnboardingEvent, recordOnboardingPublication } from "./store";
const jobs: (() => Promise<void>)[] = [];
beforeEach(() => {
  vi.resetAllMocks();
  jobs.length = 0;
  vi.stubEnv("POSTHOG_PROJECT_TOKEN", "phc_test");
  vi.stubEnv("POSTHOG_HOST", "https://eu.i.posthog.com");
  mocks.after.mockImplementation((work) => jobs.push(work));
  const query: Record<string, unknown> = {};
  for (const method of ["from", "innerJoin", "where", "orderBy"]) query[method] = () => query;
  query.limit = () => Promise.resolve([{ publishedAt: new Date("2026-10-20T00:00:00Z") }]);
  mocks.select.mockReturnValue(query);
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});
describe("server-side PostHog observations", () => {
  it("does no database or network work when telemetry is disabled", async () => {
    vi.stubEnv("POSTHOG_PROJECT_TOKEN", "");
    await recordOnboardingEvent("org", { step: "model", event: "entered" });
    await recordOnboardingPublication("org");
    expect(mocks.select).not.toHaveBeenCalled();
    expect(mocks.after).not.toHaveBeenCalled();
    expect(mocks.capture).not.toHaveBeenCalled();
  });
  it("defers work until after the response and backfills authoritative publication history", async () => {
    await recordOnboardingEvent("org", { step: "clickhouse", event: "completed" });
    expect(mocks.select).not.toHaveBeenCalled();
    expect(jobs).toHaveLength(1);
    await jobs[0]!();
    expect(mocks.capture).toHaveBeenCalledWith(
      expect.anything(),
      expect.arrayContaining([
        expect.objectContaining({
          event: "onboarding_step_completed",
          properties: expect.objectContaining({ organization_id: "org" }),
        }),
        expect.objectContaining({
          event: "onboarding_published",
          timestamp: "2026-10-20T00:00:00.000Z",
        }),
      ]),
    );
  });
  it("captures only a publication when the committed registry notifies it", async () => {
    await recordOnboardingPublication("org");
    await jobs[0]!();
    expect(mocks.capture.mock.calls[0]?.[1]).toHaveLength(1);
    expect(mocks.capture.mock.calls[0]?.[1][0]?.event).toBe("onboarding_published");
  });
  it("uses a bounded awaited fallback outside a Next request", async () => {
    mocks.after.mockImplementation(() => {
      throw new Error("No request context");
    });
    await recordOnboardingEvent("org", { step: "cli", event: "entered" });
    expect(mocks.capture).toHaveBeenCalledTimes(1);
  });
  it("never fails the caller or logs customer data when publication lookup fails", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    mocks.select.mockImplementation(() => {
      throw new Error("private-db-error");
    });
    await recordOnboardingEvent("org", { step: "answer", event: "completed" });
    await expect(jobs[0]!()).resolves.toBeUndefined();
    expect(mocks.capture).not.toHaveBeenCalled();
    expect(JSON.stringify(error.mock.calls)).not.toContain("private");
  });
});
