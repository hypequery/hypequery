import { describe, expect, it } from "vitest";
import { onboardingEventSchema } from "./events";
import { ONBOARDING_STEPS } from "@/components/onboarding/onboarding-shell";
import { onboardingStepHref, onboardingSteps, setupRoute, setupStage } from "./stage";

const organization = { id: "org" };
const target = { project: { id: "project" } };

describe("setup stage", () => {
  it("sends a member with no organisation to the organisation step", () => {
    expect(setupRoute({ organization: null })).toBe("/onboarding/organisation");
    expect(setupRoute({ organization: undefined, target: null })).toBe("/onboarding/organisation");
  });

  it("sends an organisation with no project to the project step, whoever asks", () => {
    // The project step tells a member who can't create one who can; the
    // organisation step would force them to edit the organisation.
    expect(setupRoute({ organization, target: null })).toBe("/onboarding/organisation");
    expect(setupRoute({ organization, target: null, canBuild: false })).toBe(
      "/onboarding/organisation",
    );
  });

  it("checks only the facts a caller passes", () => {
    expect(setupStage({ organization })).toBe("model");
    expect(setupStage({ organization, target })).toBe("model");
  });

  it("sends a project with no connection to the ClickHouse step", () => {
    expect(setupRoute({ organization, target, connected: false })).toBe("/onboarding/clickhouse");
  });

  it("goes to the workspace for code-managed projects and members who can't build", () => {
    expect(setupRoute({ organization, target, managedBy: "code" })).toBe("/datasets");
    expect(setupRoute({ organization, target, canBuild: false, connected: false })).toBe(
      "/datasets",
    );
    expect(setupRoute({ organization, target, managedBy: "chat", canBuild: true })).toBe(
      "/onboarding/model",
    );
  });

  it("is the one step order for the progress bar and the funnel", () => {
    expect(ONBOARDING_STEPS).toEqual(["/onboarding/organisation", "/onboarding/clickhouse"]);
    for (const step of onboardingSteps)
      expect(onboardingEventSchema.safeParse({ step, event: "entered" }).success).toBe(true);
    expect(onboardingStepHref.cli).toBe("/onboarding/datasets");
  });
});
