import { z } from "zod";

import {
  gatewayExecutionLimitsFromEnvironment,
  type GatewayExecutionLimits,
} from "@/lib/config/gateway-limits";
import { planAllowances } from "@/lib/billing/plan-catalog";

type Environment = Readonly<Record<string, string | undefined>>;

/**
 * Limits for the shared gateway limiter, enforced across every
 * gateway instance. Each rate is a sustained rate with an instantaneous burst.
 *
 * - `identity`: one credential or one signed-in user in one project. Abuse
 *   protection for a single caller.
 * - `project`: every caller of one project together.
 * - `organization`: every project of one organisation together, including
 *   concurrency, which is what bounds the load one customer puts on the
 *   executor pool.
 * - `user`: one signed-in user across every project of one organisation,
 *   for hosted MCP calls made on their behalf (an OAuth grant or an app
 *   session). A sustained rate with a burst, plus a UTC-day execution
 *   quota. API keys and embed tokens have no user and never spend it.
 * - `tenant`: one of the member's customers in one project (the
 *   project and tenant key, as in `embed_tenant`), for every REST
 *   and MCP execution scoped to that tenant, whichever credential or user
 *   makes it. A rate with a burst, plus a UTC-day execution quota, so one
 *   noisy customer can't use up the project's allowance for the rest.
 *   A project's Customer access settings replace the rate and quota.
 */
export type SharedGatewayLimits = {
  readonly identity: {
    readonly requestsPerMinute: number;
    readonly burst: number;
    readonly maxConcurrent: number;
  };
  readonly project: { readonly requestsPerMinute: number; readonly burst: number };
  readonly organization: {
    readonly requestsPerMinute: number;
    readonly burst: number;
    readonly maxConcurrent: number;
  };
  readonly user: {
    readonly requestsPerMinute: number;
    readonly burst: number;
    /** Admitted `query_dataset` calls per UTC day. */
    readonly dailyExecutions: number;
  };
  readonly tenant: {
    readonly requestsPerMinute: number;
    readonly burst: number;
    /** Admitted dataset executions per UTC day. */
    readonly dailyExecutions: number;
  };
};

/** Commercial plans live in the catalog; absent assignments stay on the private-beta plan. */
export type { OrganizationPlan } from "@/lib/billing/plan-catalog";

/**
 * Private-beta values recorded by decision 0010. The identity
 * values match the process-local beta limits (600 a minute, 8 at once); the
 * organisation's concurrency matches one gateway instance's former global cap.
 *
 * The per-user values are interim: an agent working for one person
 * rarely needs more than a couple of queries a second, and 5,000 a day is far
 * above an interactive session while still bounding a runaway loop. The plan
 * catalog should read its per-plan `user` allowances from here (and
 * from `limits_json` overrides) rather than define a second source.
 *
 * The per-tenant values are also interim: a quarter of the
 * project's rate, so at least four customers can each run flat out at
 * once, and a daily quota well above a busy customer's dashboards while still
 * bounding one stuck in a loop.
 */
export const BETA_SHARED_GATEWAY_LIMITS: SharedGatewayLimits = Object.freeze({
  identity: Object.freeze({ requestsPerMinute: 600, burst: 60, maxConcurrent: 8 }),
  project: Object.freeze({ requestsPerMinute: 1_200, burst: 120 }),
  organization: Object.freeze({ requestsPerMinute: 3_000, burst: 300, maxConcurrent: 64 }),
  user: Object.freeze({ requestsPerMinute: 120, burst: 30, dailyExecutions: 5_000 }),
  tenant: Object.freeze({ requestsPerMinute: 300, burst: 60, dailyExecutions: 20_000 }),
});

/** Tight, so a local loop cannot hammer a developer's ClickHouse. */
export const LOCAL_SHARED_GATEWAY_LIMITS: SharedGatewayLimits = Object.freeze({
  identity: Object.freeze({ requestsPerMinute: 30, burst: 10, maxConcurrent: 2 }),
  project: Object.freeze({ requestsPerMinute: 60, burst: 20 }),
  organization: Object.freeze({ requestsPerMinute: 120, burst: 40, maxConcurrent: 16 }),
  user: Object.freeze({ requestsPerMinute: 30, burst: 10, dailyExecutions: 500 }),
  tenant: Object.freeze({ requestsPerMinute: 30, burst: 10, dailyExecutions: 1_000 }),
});

const VARIABLES = [
  ["identity", "burst", "HYPEQUERY_GATEWAY_IDENTITY_BURST"],
  ["project", "requestsPerMinute", "HYPEQUERY_GATEWAY_PROJECT_REQUESTS_PER_MINUTE"],
  ["project", "burst", "HYPEQUERY_GATEWAY_PROJECT_BURST"],
  ["organization", "requestsPerMinute", "HYPEQUERY_GATEWAY_ORGANIZATION_REQUESTS_PER_MINUTE"],
  ["organization", "burst", "HYPEQUERY_GATEWAY_ORGANIZATION_BURST"],
  ["organization", "maxConcurrent", "HYPEQUERY_GATEWAY_ORGANIZATION_MAX_CONCURRENT"],
  ["user", "requestsPerMinute", "HYPEQUERY_GATEWAY_USER_REQUESTS_PER_MINUTE"],
  ["user", "burst", "HYPEQUERY_GATEWAY_USER_BURST"],
  ["user", "dailyExecutions", "HYPEQUERY_GATEWAY_USER_DAILY_EXECUTIONS"],
  ["tenant", "requestsPerMinute", "HYPEQUERY_GATEWAY_TENANT_REQUESTS_PER_MINUTE"],
  ["tenant", "burst", "HYPEQUERY_GATEWAY_TENANT_BURST"],
  ["tenant", "dailyExecutions", "HYPEQUERY_GATEWAY_TENANT_DAILY_EXECUTIONS"],
] as const;

/** The largest value any limit takes, from a variable, an override or a setting. */
export const MAX_GATEWAY_LIMIT_VALUE = 1_000_000;
const MAX_VALUE = MAX_GATEWAY_LIMIT_VALUE;

type MutableLimits = {
  -readonly [Scope in keyof SharedGatewayLimits]: {
    -readonly [Field in keyof SharedGatewayLimits[Scope]]: number;
  };
};

function copy(limits: SharedGatewayLimits): MutableLimits {
  return {
    identity: { ...limits.identity },
    project: { ...limits.project },
    organization: { ...limits.organization },
    user: { ...limits.user },
    tenant: { ...limits.tenant },
  };
}

function freeze(limits: MutableLimits): SharedGatewayLimits {
  return Object.freeze({
    identity: Object.freeze(limits.identity),
    project: Object.freeze(limits.project),
    organization: Object.freeze(limits.organization),
    user: Object.freeze(limits.user),
    tenant: Object.freeze(limits.tenant),
  });
}

/**
 * The deployment's default shared limits. The per-identity rate and
 * concurrency come from the existing gateway variables, so one setting still
 * means one thing; the rest have variables of their own.
 */
export function sharedGatewayLimitsFromEnvironment(
  environment: Environment,
  processLocal: GatewayExecutionLimits = gatewayExecutionLimitsFromEnvironment(environment),
): SharedGatewayLimits {
  const limits = copy(
    environment.NODE_ENV === "production"
      ? BETA_SHARED_GATEWAY_LIMITS
      : LOCAL_SHARED_GATEWAY_LIMITS,
  );
  limits.identity.requestsPerMinute = Math.max(
    1,
    Math.round((processLocal.maxRequestsPerWindow * 60_000) / processLocal.windowMs),
  );
  limits.identity.maxConcurrent = processLocal.maxConcurrentPerIdentity;

  const errors: string[] = [];
  for (const [scope, field, name] of VARIABLES) {
    const raw = environment[name]?.trim();
    if (!raw) continue;
    const parsed = Number(raw);
    if (!Number.isSafeInteger(parsed) || parsed < 1 || parsed > MAX_VALUE) {
      errors.push(`${name} must be an integer from 1 through ${MAX_VALUE}.`);
      continue;
    }
    (limits[scope] as Record<string, number>)[field] = parsed;
  }
  if (errors.length) {
    throw new Error(`Invalid gateway limits:\n${errors.map((error) => `- ${error}`).join("\n")}`);
  }
  return freeze(limits);
}

const positive = z.number().int().min(1).max(MAX_VALUE);
const overrideSchema = z
  .object({
    identity: z
      .object({ requestsPerMinute: positive, burst: positive, maxConcurrent: positive })
      .partial()
      .strict(),
    project: z.object({ requestsPerMinute: positive, burst: positive }).partial().strict(),
    organization: z
      .object({ requestsPerMinute: positive, burst: positive, maxConcurrent: positive })
      .partial()
      .strict(),
    user: z
      .object({ requestsPerMinute: positive, burst: positive, dailyExecutions: positive })
      .partial()
      .strict(),
    tenant: z
      .object({ requestsPerMinute: positive, burst: positive, dailyExecutions: positive })
      .partial()
      .strict(),
  })
  .partial()
  .strict();

/**
 * Applies a plan's commercial scopes (organisation and per-user) to the
 * deployment defaults. Caller, project and tenant limits are platform safety
 * and never come from a plan (decision 0010).
 */
export function applyPlanGatewayLimits(
  defaults: SharedGatewayLimits,
  plan: unknown,
): SharedGatewayLimits {
  const { gateway } = planAllowances(plan);
  if (!gateway.organization && !gateway.user) return defaults;
  const limits = copy(defaults);
  Object.assign(limits.organization, gateway.organization);
  Object.assign(limits.user, gateway.user);
  return freeze(limits);
}

/**
 * Applies an organisation's stored override to the defaults. An override that
 * doesn't parse is ignored rather than trusted, so a bad row can only fail back
 * to the deployment defaults, never to unlimited.
 */
export function applyOrganizationGatewayLimits(
  defaults: SharedGatewayLimits,
  override: unknown,
): SharedGatewayLimits {
  const parsed = overrideSchema.safeParse(override);
  if (!parsed.success) return defaults;
  const limits = copy(defaults);
  Object.assign(limits.identity, parsed.data.identity);
  Object.assign(limits.project, parsed.data.project);
  Object.assign(limits.organization, parsed.data.organization);
  Object.assign(limits.user, parsed.data.user);
  Object.assign(limits.tenant, parsed.data.tenant);
  return freeze(limits);
}

/**
 * A project's per-tenant settings from Settings › Customer access.
 *Null means "use the organisation's default".
 */
export type ProjectTenantLimits = {
  readonly requestsPerMinute: number | null;
  readonly dailyExecutions: number | null;
};

/**
 * Replaces the per-tenant rate and quota with a project's settings. A
 * set rate keeps the default burst unless that is larger than a minute's
 * worth, so a customer who asks for 10 a minute never gets 60 at once. The
 * project and organisation limits still apply on top, so a raised value
 * can never let one tenant exceed what its project may use.
 */
export function applyProjectTenantLimits(
  limits: SharedGatewayLimits,
  settings: ProjectTenantLimits | undefined,
): SharedGatewayLimits {
  if (!settings || (settings.requestsPerMinute === null && settings.dailyExecutions === null)) {
    return limits;
  }
  const next = copy(limits);
  if (settings.requestsPerMinute !== null) {
    next.tenant.requestsPerMinute = settings.requestsPerMinute;
    next.tenant.burst = Math.min(limits.tenant.burst, settings.requestsPerMinute);
  }
  if (settings.dailyExecutions !== null) next.tenant.dailyExecutions = settings.dailyExecutions;
  return freeze(next);
}
