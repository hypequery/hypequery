/**
 * Plan allowance refusals (decision 0014 §7 amended 2026-11-20): the
 * codes, status and wording every surface uses when an organisation's plan
 * refuses something, and the window usage is counted over. Pure, with no
 * server imports; the reads are `plan-enforcement.ts` and
 * `lib/limits/execution-allowance.ts`.
 *
 * Every plan refusal is `402 Payment Required`: it is the plan, not a burst,
 * so waiting a few seconds (what a `429` invites) never helps. Retrying
 * clients and agents treat a 402 as final, and the message says what to do.
 * That includes a paid plan's monthly execution cap: it lifts at the
 * month's end, which the message names, but a retrying client would wait
 * days, so it is a 402 like the rest rather than a 429 with `Retry-After`.
 */

import type { AllowancePeriod, OrganizationPlan, PlanAllowances } from "./plan-catalog";

export const PLAN_LIMIT_STATUS = 402;

export const PLAN_LIMIT_CODES = {
  aiCredit: "HQ_CLOUD_PLAN_AI_CREDIT_EXHAUSTED",
  executions: "HQ_CLOUD_PLAN_EXECUTIONS_EXHAUSTED",
  /** A paid plan's hard monthly cap, past its soft allowance. */
  executionCap: "HQ_CLOUD_PLAN_EXECUTION_CAP_REACHED",
  projects: "HQ_CLOUD_PLAN_PROJECT_LIMIT",
  seats: "HQ_CLOUD_PLAN_SEAT_LIMIT",
  /** The trial's days are over; queries and chat stop until it upgrades or is extended. */
  trialEnded: "HQ_CLOUD_PLAN_TRIAL_ENDED",
} as const;

export type PlanLimit = keyof typeof PLAN_LIMIT_CODES;
export type PlanLimitCode = (typeof PLAN_LIMIT_CODES)[PlanLimit];

/** One docs page per code, at the same address as the gateway's other errors. */
export function planLimitDocsUrl(code: PlanLimitCode) {
  return `https://hypequery.com/docs/errors/${code
    .replace(/^HQ_CLOUD_/, "")
    .toLowerCase()
    .replaceAll("_", "-")}`;
}

export type PlanLimitRefusal = {
  readonly limit: PlanLimit;
  readonly code: PlanLimitCode;
  readonly message: string;
  readonly plan: OrganizationPlan;
  readonly period: AllowancePeriod;
  /** When a monthly allowance starts again; null for a trial's totals, which never reset. */
  readonly resetsAt: Date | null;
};

/** The half-open window usage counts over: all time for a trial, the UTC month otherwise. */
export function allowanceWindow(
  period: AllowancePeriod,
  now: Date,
): { readonly from: Date | null; readonly until: Date | null } {
  if (period === "trial") return { from: null, until: null };
  return {
    from: new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)),
    until: new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1)),
  };
}

/**
 * Whether the organisation's trial is over. Only `beta` carries an end
 * date (`readOrganizationPlan`), so a paid plan never reads as ended.
 */
export function trialHasEnded(trialEndsAt: Date | null, now: Date): boolean {
  return trialEndsAt !== null && trialEndsAt.getTime() <= now.getTime();
}

/**
 * Open sign-up (2026-12-03): a trial that runs out can upgrade or book a call
 * with the founders to have it extended. Every trial refusal names both.
 */
export const TRIAL_EXTENSION_URL = "https://cal.com/luke-reilly-jdi9su/hypequery-chat";

/**
 * What an embedded end user or tenant is told when the provider's plan
 * refuses their query: nothing of the provider's billing reaches their
 * customers (as `EMBED_CHAT_UNAVAILABLE` for embedded chat). The code stays
 * the plan's, for the provider's Logs.
 */
export const END_USER_PLAN_LIMIT_MESSAGE = "This data isn't available right now.";

/** Where an Admin goes from each plan. */
const UPGRADE: Readonly<Record<OrganizationPlan, string>> = {
  beta: `An organisation Admin can upgrade to Build or Scale, or book a call to extend the trial: ${TRIAL_EXTENSION_URL}`,
  starter: "An organisation Admin can upgrade to Scale for more.",
  pro: "Contact hypequery about an Enterprise plan for more.",
  // A self-hosted instance has no allowance, so nothing refuses and this is never shown.
  self_hosted: "",
};

const count = (value: number) => value.toLocaleString("en-US");
const day = (date: Date) => date.toISOString().slice(0, 10);

function message(limit: PlanLimit, plan: OrganizationPlan, allowances: PlanAllowances, now: Date) {
  const { until } = allowanceWindow(allowances.period, now);
  const trial = allowances.period === "trial";
  const renews = until ? ` It renews on ${day(until)} (UTC).` : "";
  switch (limit) {
    case "aiCredit": {
      const dollars = `$${count((allowances.assistant.creditCents ?? 0) / 100)}`;
      return trial
        ? `Your free trial's ${dollars} of AI credit is used up.`
        : `Your organisation has used this month's ${dollars} of AI credit on the ${allowances.label} plan.${renews}`;
    }
    case "executions": {
      const executions = count(allowances.executions ?? 0);
      return trial
        ? `Your free trial's ${executions} query executions are used up.`
        : `Your organisation has used this month's ${executions} executions on the ${allowances.label} plan.${renews}`;
    }
    case "executionCap": {
      const cap = count(allowances.monthlyExecutionCap ?? 0);
      return `Your organisation has reached the ${cap} executions a month the ${allowances.label} plan allows, overage included.${renews}`;
    }
    case "projects": {
      const projects = allowances.projects ?? 0;
      return `The ${allowances.label} plan includes ${count(projects)} project${projects === 1 ? "" : "s"}.`;
    }
    case "seats":
      return `The ${allowances.label} plan includes ${count(allowances.seats ?? 0)} seats, pending invitations included. Remove a member or cancel an invitation to free one.`;
    case "trialEnded":
      return "Your free trial has ended.";
  }
}

/** The refusal for `limit` on this plan, with the upgrade pointer every message ends with. */
export function planLimitRefusal(
  limit: PlanLimit,
  plan: OrganizationPlan,
  allowances: PlanAllowances,
  now: Date,
): PlanLimitRefusal {
  const metered = limit === "aiCredit" || limit === "executions" || limit === "executionCap";
  return {
    limit,
    code: PLAN_LIMIT_CODES[limit],
    message: `${message(limit, plan, allowances, now)} ${UPGRADE[plan]}`,
    plan,
    period: allowances.period,
    resetsAt: metered ? allowanceWindow(allowances.period, now).until : null,
  };
}

/**
 * A plan refusal raised where the caller can't return a response itself
 * (project provisioning, Better Auth's hooks); the route or operation turns
 * it into its own error.
 */
export class PlanLimitError extends Error {
  constructor(readonly refusal: PlanLimitRefusal) {
    super(refusal.message);
    this.name = "PlanLimitError";
  }
}

/**
 * The JSON body the app's own routes answer a plan refusal with; a trial's also
 * carries where to book the call that extends it.
 */
export function planLimitBody(refusal: PlanLimitRefusal) {
  return {
    error: refusal.message,
    code: refusal.code,
    docsUrl: planLimitDocsUrl(refusal.code),
    ...(refusal.period === "trial" ? { extendTrialUrl: TRIAL_EXTENSION_URL } : {}),
  };
}

/**
 * Whether a message is a plan refusal: every one ends with where to go next
 * (`UPGRADE`). For screens that get the message without its code.
 */
export function isPlanLimitMessage(message: string | null | undefined): boolean {
  return (
    Boolean(message) && /(?:upgrade to (?:Build|Scale)|Enterprise plan for more)/i.test(message!)
  );
}

export type TrialLimit = "aiCredit" | "executions" | "trialEnded";

const TRIAL_LIMIT_MESSAGES: readonly (readonly [TrialLimit, RegExp])[] = [
  ["aiCredit", /^Your free trial's \S+ of AI credit is used up\./],
  ["executions", /^Your free trial's [\d,]+ query executions are used up\./],
  ["trialEnded", /^Your free trial has ended\./],
];

/**
 * Which trial allowance a refusal's message says ran out, or null. The chat
 * and the cards in the app get a refusal as its message alone (the shared chat
 * keeps no code), so they recognise the trial's own wording above.
 */
export function trialLimitInMessage(message: string | null | undefined): TrialLimit | null {
  if (!message) return null;
  return TRIAL_LIMIT_MESSAGES.find(([, pattern]) => pattern.test(message))?.[0] ?? null;
}
