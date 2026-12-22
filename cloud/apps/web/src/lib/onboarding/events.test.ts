import { describe, expect, it } from "vitest";
import { onboardingEventSchema } from "./events";
describe("onboarding event input", () => {
  it("accepts step observations and intentional skips only", () => {
    expect(onboardingEventSchema.safeParse({ step: "model", event: "skipped" }).success).toBe(true);
    expect(onboardingEventSchema.safeParse({ step: "cli", event: "skipped" }).success).toBe(true);
    for (const step of ["organisation", "project", "clickhouse"])
      expect(onboardingEventSchema.safeParse({ step, event: "skipped" }).success).toBe(false);
  });
  it("refuses forged milestones, organization IDs, timestamps, and customer data", () => {
    for (const input of [
      { step: "answer", event: "completed" },
      { step: "model", event: "completed" },
      { step: "cli", event: "completed" },
      { step: "publish", event: "completed" },
      { step: "model", event: "entered", organizationId: "other" },
      { step: "model", event: "entered", firstSeenAt: "2020-01-01" },
      { step: "model", event: "entered", query: "SELECT secret" },
    ])
      expect(onboardingEventSchema.safeParse(input).success).toBe(false);
  });
  it("accepts upload events on the ClickHouse step only, with no file details", () => {
    for (const event of [
      "upload_started",
      "upload_loaded",
      "upload_failed",
      "upload_retried_as_text",
      "upload_deleted",
    ]) {
      expect(onboardingEventSchema.safeParse({ step: "clickhouse", event }).success).toBe(true);
      expect(onboardingEventSchema.safeParse({ step: "model", event }).success).toBe(false);
    }
    expect(
      onboardingEventSchema.safeParse({
        step: "clickhouse",
        event: "upload_started",
        filename: "customers.csv",
      }).success,
    ).toBe(false);
  });
});
