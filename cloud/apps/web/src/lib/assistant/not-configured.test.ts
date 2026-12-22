import { describe, expect, it } from "vitest";

import { assistantNotConfiguredMessage } from "./not-configured";

describe("the assistant without an API key", () => {
  it("names the setting on a self-hosted instance", () => {
    expect(assistantNotConfiguredMessage({})).toContain("ANTHROPIC_API_KEY");
  });

  it("names nothing on our hosted deployment", () => {
    expect(assistantNotConfiguredMessage({ HYPEQUERY_CLOUD_REGION: "eu" })).toBe(
      "The AI assistant is not configured.",
    );
  });
});
