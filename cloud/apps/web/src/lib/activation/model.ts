export const ACTIVATION_MILESTONES = [
  "published_first_release",
  "cloud_first_query_succeeded",
  "mcp_client_initialized",
  "mcp_first_tool_succeeded",
  "rest_first_request_succeeded",
  "sdk_first_request_succeeded",
  "customer_access_configured",
  "test_customer_query_succeeded",
  "brand_saved",
  "slack_connect_requested",
  "feedback_submitted",
] as const;

export type ActivationMilestone = (typeof ACTIVATION_MILESTONES)[number];

export const ACTIVATION_SOURCES = [
  "publication",
  "cloud_chat",
  "mcp",
  "gateway",
  "settings",
  "support",
  "feedback",
] as const;

export type ActivationSource = (typeof ACTIVATION_SOURCES)[number];

export type ActivationNextAction =
  "publish" | "ask-first-question" | "connect-external" | "explore-more";

export type ActivationObservation = {
  readonly milestone: ActivationMilestone;
  readonly occurredAt: Date;
};

export type ActivationSummary = {
  /** First authoritative observation of each completed milestone. */
  readonly milestones: Partial<Record<ActivationMilestone, string>>;
  /** First successful data/tool call outside the app authoring flow. */
  readonly externallyActivatedAt: string | null;
  readonly nextAction: ActivationNextAction;
};

const EXTERNAL_SUCCESS = new Set<ActivationMilestone>([
  "mcp_first_tool_succeeded",
  "rest_first_request_succeeded",
  "sdk_first_request_succeeded",
  "test_customer_query_succeeded",
]);

/**
 * Pure reduction shared by the store, route tests and future launchpad UI.
 * `chat: false` is a code-managed project, which has no Production chat to ask.
 */
export function activationSummary(
  rows: readonly ActivationObservation[],
  { chat = true }: { readonly chat?: boolean } = {},
): ActivationSummary {
  const first = new Map<ActivationMilestone, Date>();
  for (const row of rows) {
    const current = first.get(row.milestone);
    if (!current || row.occurredAt < current) first.set(row.milestone, row.occurredAt);
  }
  const milestones: Partial<Record<ActivationMilestone, string>> = {};
  for (const milestone of ACTIVATION_MILESTONES) {
    const occurredAt = first.get(milestone);
    if (occurredAt) milestones[milestone] = occurredAt.toISOString();
  }
  const external = [...first.entries()]
    .filter(([milestone]) => EXTERNAL_SUCCESS.has(milestone))
    .map(([, occurredAt]) => occurredAt)
    .sort((left, right) => left.getTime() - right.getTime())[0];
  // A project already answering outside the app is past the setup steps, whether
  // or not anyone asked in the app first; and a step that can't be done is skipped.
  const nextAction: ActivationNextAction = !first.has("published_first_release")
    ? "publish"
    : external
      ? "explore-more"
      : chat && !first.has("cloud_first_query_succeeded")
        ? "ask-first-question"
        : "connect-external";
  return {
    milestones,
    externallyActivatedAt: external?.toISOString() ?? null,
    nextAction,
  };
}
