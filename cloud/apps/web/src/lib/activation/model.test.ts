import { describe, expect, it } from "vitest";

import { activationSummary, type ActivationObservation } from "./model";

const at = (milestone: ActivationObservation["milestone"], date: string) => ({
  milestone,
  occurredAt: new Date(date),
});

describe("activationSummary", () => {
  it("recommends the next step from authoritative milestones", () => {
    expect(activationSummary([])).toMatchObject({ nextAction: "publish" });
    expect(
      activationSummary([at("published_first_release", "2026-01-01T00:00:00Z")]),
    ).toMatchObject({ nextAction: "ask-first-question" });
    expect(
      activationSummary([
        at("published_first_release", "2026-01-01T00:00:00Z"),
        at("cloud_first_query_succeeded", "2026-01-01T00:01:00Z"),
      ]),
    ).toMatchObject({ nextAction: "connect-external", externallyActivatedAt: null });
  });

  it("doesn't send a project that already answers outside the app back to the chat", () => {
    // Published from code, then a REST call: no app question was ever asked.
    expect(
      activationSummary([
        at("published_first_release", "2026-01-01T00:00:00Z"),
        at("rest_first_request_succeeded", "2026-01-01T00:05:00Z"),
      ]),
    ).toMatchObject({
      nextAction: "explore-more",
      externallyActivatedAt: "2026-01-01T00:05:00.000Z",
    });
  });

  it("skips the chat step for a code-managed project, which has no chat", () => {
    const published = [at("published_first_release", "2026-01-01T00:00:00Z")];
    expect(activationSummary(published, { chat: false }).nextAction).toBe("connect-external");
    expect(activationSummary(published).nextAction).toBe("ask-first-question");
    expect(activationSummary([], { chat: false }).nextAction).toBe("publish");
  });

  it("uses the first occurrence and the first external success", () => {
    expect(
      activationSummary([
        at("published_first_release", "2026-01-01T00:00:01Z"),
        at("published_first_release", "2026-01-01T00:00:00Z"),
        at("cloud_first_query_succeeded", "2026-01-01T00:01:00Z"),
        at("rest_first_request_succeeded", "2026-01-01T00:03:00Z"),
        at("mcp_first_tool_succeeded", "2026-01-01T00:02:00Z"),
      ]),
    ).toEqual({
      milestones: {
        published_first_release: "2026-01-01T00:00:00.000Z",
        cloud_first_query_succeeded: "2026-01-01T00:01:00.000Z",
        mcp_first_tool_succeeded: "2026-01-01T00:02:00.000Z",
        rest_first_request_succeeded: "2026-01-01T00:03:00.000Z",
      },
      externallyActivatedAt: "2026-01-01T00:02:00.000Z",
      nextAction: "explore-more",
    });
  });

  it("does not count client initialization alone as external activation", () => {
    const summary = activationSummary([
      at("published_first_release", "2026-01-01T00:00:00Z"),
      at("cloud_first_query_succeeded", "2026-01-01T00:01:00Z"),
      at("mcp_client_initialized", "2026-01-01T00:02:00Z"),
    ]);
    expect(summary.externallyActivatedAt).toBeNull();
    expect(summary.nextAction).toBe("connect-external");
  });
});
