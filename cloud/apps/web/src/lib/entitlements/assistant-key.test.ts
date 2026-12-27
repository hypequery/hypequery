import { describe, expect, it } from "vitest";

import { assistantNotConfiguredMessage, assistantUnavailable } from "./assistant-key";

describe("the assistant without an API key", () => {
  it("names the setting on a self-hosted instance", () => {
    expect(assistantNotConfiguredMessage({})).toContain("ANTHROPIC_API_KEY");
  });

  it("is available once a key is set", () => {
    expect(assistantUnavailable({ ANTHROPIC_API_KEY: "sk-test" })).toBeNull();
    expect(assistantUnavailable({ ANTHROPIC_API_KEY: " " })).toBe(
      assistantNotConfiguredMessage({}),
    );
  });

  it("names nothing on our hosted deployment", () => {
    expect(assistantNotConfiguredMessage({ HYPEQUERY_CLOUD_REGION: "eu" })).toBe(
      "The AI assistant is not configured.",
    );
  });
});
