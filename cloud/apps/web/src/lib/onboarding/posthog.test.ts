import { afterEach, describe, expect, it, vi } from "vitest";
import { capturePostHogEvents, onboardingPostHogEvents, posthogConfiguration } from "./posthog";
const now = new Date("2026-10-23T12:00:00Z");
const publishedAt = new Date("2026-10-20T10:00:00Z");
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});
describe("PostHog onboarding capture", () => {
  it("requires an explicit project token and ingestion host", () => {
    vi.stubEnv("POSTHOG_PROJECT_TOKEN", "");
    vi.stubEnv("POSTHOG_HOST", "");
    expect(posthogConfiguration()).toBeNull();
    vi.stubEnv("POSTHOG_PROJECT_TOKEN", "phc_test");
    expect(posthogConfiguration()).toBeNull();
    vi.stubEnv("POSTHOG_HOST", "https://eu.i.posthog.com/");
    expect(posthogConfiguration()).toEqual({
      token: "phc_test",
      endpoint: "https://eu.i.posthog.com/batch/",
    });
    for (const host of [
      "http://posthog.example",
      "https://user:password@posthog.example",
      "https://posthog.example?token=secret",
      "not a url",
    ]) {
      vi.stubEnv("POSTHOG_HOST", host);
      expect(posthogConfiguration()).toBeNull();
    }
  });
  it("sends only allowlisted organisation-level data without profiles or IP enrichment", () => {
    const input = {
      step: "clickhouse" as const,
      event: "completed" as const,
      query: "secret",
      userId: "private-user",
      result: "private-result",
    };
    const [event] = onboardingPostHogEvents("org", input, null, now);
    expect(event).toMatchObject({
      event: "onboarding_step_completed",
      timestamp: now.toISOString(),
      properties: {
        distinct_id: "organization:org",
        organization_id: "org",
        step: "clickhouse",
        $process_person_profile: false,
        $geoip_disable: true,
        schema_version: 1,
      },
    });
    const payload = JSON.stringify(event);
    expect(payload).not.toContain("secret");
    expect(payload).not.toContain("private");
  });
  it("names upload funnel events without the step prefix", () => {
    const [event] = onboardingPostHogEvents(
      "org",
      { step: "clickhouse", event: "upload_loaded" },
      null,
      now,
    );
    expect(event).toMatchObject({
      event: "onboarding_upload_loaded",
      properties: { step: "clickhouse" },
    });
  });
  it("marks returning organisations using immutable publication history", () => {
    expect(
      onboardingPostHogEvents("org", { step: "project", event: "entered" }, { publishedAt }, now)[0]
        ?.properties.had_published_before_observation,
    ).toBe(true);
    expect(
      onboardingPostHogEvents(
        "org",
        { step: "project", event: "entered" },
        { publishedAt: new Date(now.getTime() + 1) },
        now,
      )[0]?.properties.had_published_before_observation,
    ).toBe(false);
  });
  it("keeps canonical publication UUID and timestamp stable across retries and later observations", () => {
    const one = onboardingPostHogEvents(
      "org",
      { step: "project", event: "entered" },
      { publishedAt },
      now,
    )[1]!;
    const two = onboardingPostHogEvents("org", null, { publishedAt }, new Date())[0]!;
    expect(one).toEqual(two);
    expect(one.timestamp).toBe(publishedAt.toISOString());
    expect(one.uuid).toMatch(/^[\da-f]{8}-[\da-f]{4}-5[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/);
    expect(onboardingPostHogEvents("other", null, { publishedAt }, now)[0]?.uuid).not.toBe(
      one.uuid,
    );
  });
  it("records repeated entered observations for inactivity without fabricating first events", () => {
    const one = onboardingPostHogEvents("org", { step: "model", event: "entered" }, null, now)[0]!;
    const two = onboardingPostHogEvents(
      "org",
      { step: "model", event: "entered" },
      null,
      new Date(now.getTime() + 60000),
    )[0]!;
    expect(one.uuid).not.toBe(two.uuid);
    expect(one.timestamp).not.toBe(two.timestamp);
    expect(
      onboardingPostHogEvents("org", { step: "answer", event: "completed" }, null, now)[0]?.event,
    ).toBe("onboarding_verified_answer");
    expect(onboardingPostHogEvents("org", null, null, now)).toEqual([]);
  });
  it("retries transient failures with identical UUIDs and a shared total deadline", async () => {
    const fetch = vi
      .fn()
      .mockResolvedValueOnce({ ok: false, status: 503 })
      .mockResolvedValueOnce({ ok: true, status: 200 });
    vi.stubGlobal("fetch", fetch);
    await capturePostHogEvents(
      { token: "phc_test", endpoint: "https://eu.i.posthog.com/batch/" },
      onboardingPostHogEvents("org", { step: "project", event: "entered" }, null, now),
    );
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(fetch.mock.calls[0]?.[1].body).toEqual(fetch.mock.calls[1]?.[1].body);
    expect(fetch.mock.calls[0]?.[1].signal).toBe(fetch.mock.calls[1]?.[1].signal);
    expect(JSON.parse(fetch.mock.calls[0]?.[1].body)).toMatchObject({
      token: "phc_test",
      batch: [{ event: "onboarding_step_entered" }],
    });
  });
  it("does not retry invalid payloads or expose tokens and error bodies in logs", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const fetch = vi.fn().mockResolvedValue({ ok: false, status: 400, body: "private response" });
    vi.stubGlobal("fetch", fetch);
    await expect(
      capturePostHogEvents(
        { token: "secret-token", endpoint: "https://eu.i.posthog.com/batch/" },
        onboardingPostHogEvents("org", { step: "cli", event: "skipped" }, null, now),
      ),
    ).resolves.toBeUndefined();
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(error.mock.calls)).not.toContain("secret");
    expect(JSON.stringify(error.mock.calls)).not.toContain("private");
  });
  it("swallows network failures after at most one retry", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const fetch = vi.fn().mockRejectedValue(new Error("private-url"));
    vi.stubGlobal("fetch", fetch);
    await expect(
      capturePostHogEvents(
        { token: "phc_test", endpoint: "https://eu.i.posthog.com/batch/" },
        onboardingPostHogEvents("org", { step: "cli", event: "entered" }, null, now),
      ),
    ).resolves.toBeUndefined();
    expect(fetch).toHaveBeenCalledTimes(2);
  });
});
