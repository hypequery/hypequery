/**
 * Which setup step a member is on, decided in one place. Pages and layouts
 * pass what they already read (the organisation, the selected project, and
 * where it matters the connection and who builds the model) and redirect to
 * `setupRoute(...)`. A fact left out (`undefined`) is not checked; `null`
 * means the caller looked and there is none.
 *
 * Pure, so the onboarding shell (a client component) shares the step order.
 */

/** Setup in order; also the funnel's step names (`lib/onboarding/events.ts`). */
export const onboardingSteps = ["organisation", "project", "clickhouse", "model", "cli"] as const;
export type OnboardingStep = (typeof onboardingSteps)[number];

export const onboardingStepHref = {
  organisation: "/onboarding/organisation",
  // Named on the organisation step, with the organisation and its URL.
  project: "/onboarding/organisation",
  clickhouse: "/onboarding/clickhouse",
  // Routes on to the setup chat, or the workspace for a code-managed project.
  model: "/onboarding/model",
  // The CLI path's page.
  cli: "/onboarding/datasets",
} as const satisfies Record<OnboardingStep, string>;

/** The form steps before the setup chat, which has its own full-screen frame. */
export const onboardingFormSteps = [
  "organisation",
  "clickhouse",
] as const satisfies readonly OnboardingStep[];

/** Where the workspace starts once setup has nothing to ask of this member. */
export const WORKSPACE_HREF = "/datasets";

export type SetupFacts = {
  /** The active organisation (or its request context); null when the member has none. */
  organization: unknown;
  /** The selected project; null when the organisation has none yet. */
  target?: unknown;
  /** Whether the project has a saved ClickHouse connection. */
  connected?: boolean;
  /** Who builds the project's model: a code-managed project has no setup chat. */
  managedBy?: "code" | "chat" | null;
  /** The member may build the model (`deployment:publish`). */
  canBuild?: boolean;
};

export type SetupStage = Exclude<OnboardingStep, "cli"> | "workspace";

/**
 * The first step that is not done. A project with no project yet goes to the
 * project step for everyone: a member who can't create one is told who can
 * there, rather than being sent back to edit the organisation.
 */
export function setupStage(facts: SetupFacts): SetupStage {
  if (!facts.organization) return "organisation";
  if (facts.target === null) return "project";
  if (facts.canBuild === false || facts.managedBy === "code") return "workspace";
  if (facts.connected === false) return "clickhouse";
  return "model";
}

export function setupStageHref(stage: SetupStage): string {
  return stage === "workspace" ? WORKSPACE_HREF : onboardingStepHref[stage];
}

/** The route that continues setup from these facts. */
export function setupRoute(facts: SetupFacts): string {
  return setupStageHref(setupStage(facts));
}
