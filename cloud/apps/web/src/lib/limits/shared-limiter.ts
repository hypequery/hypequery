import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";

import { embedSettings, organizationGatewayLimits, projects } from "@/db/schema";
import {
  applyProjectTenantLimits,
  applyOrganizationGatewayLimits,
  applyPlanGatewayLimits,
  sharedGatewayLimitsFromEnvironment,
  type ProjectTenantLimits,
  type OrganizationPlan,
  type SharedGatewayLimits,
} from "@/lib/config/shared-gateway-limits";
import { gatewayExecutionLimitsFromEnvironment } from "@/lib/config/gateway-limits";
import {
  createCloudGatewayExecutionLimiter,
  type CloudGatewayExecutionLimiter,
  type CloudGatewayExecutionPermit,
  type GatewayLimitRefusal,
} from "./execution-limiter";
import type { GatewayLimiterStore } from "./limiter-store";

/** Who a request counts against. `identity` comes from `gatewayLimiterIdentity`. */
export type GatewayLimiterScope = {
  readonly projectId: string;
  readonly identity: string;
  /** Resolved from the project when the caller doesn't already know it. */
  readonly organizationId?: string;
  /**
   * The bucket to use if the store is unreachable, when it should be coarser
   * than `identity`. Embedded end users share their minting credential's, so
   * an outage can't let one credential multiply its budget by minting subjects.
   */
  readonly fallbackIdentity?: string;
  /**
   * The signed-in user an MCP request is made for (an OAuth grant or the app
   * session), whose per-user rate and daily quota it also spends, keyed by
   * organisation and user. Absent for API keys and embed tokens, and for a
   * member's REST queries: the allowance is sized for one agent, and a
   * dashboard's tiles ask more than its burst at once. Those spend the
   * member's `identity`, the project's and the organisation's.
   */
  readonly user?: { readonly userId: string };
  /**
   * The member's customer the execution is scoped to: the end-user
   * token's tenant, the tenant an API key selected or is bound to, or a
   * tenant MCP grant's. Its per-tenant rate and daily quota are spent too,
   * keyed by project and tenant key like `embed_tenant`. Absent for
   * unscoped calls.
   */
  readonly tenantKey?: string;
};

export interface GatewayExecutionLimiter {
  acquire(scope: GatewayLimiterScope): Promise<CloudGatewayExecutionPermit>;
}

export type GatewayLimiterStoreUnavailableEvent = {
  readonly event: "gateway_limiter_store_unavailable";
  readonly fallback: "process-local";
};

export interface SharedGatewayLimiterOptions {
  readonly store?: GatewayLimiterStore;
  readonly defaults?: SharedGatewayLimits;
  /** Used when the store can't be reached: conservative, never unlimited. */
  readonly fallback?: CloudGatewayExecutionLimiter;
  readonly organizationOf?: (projectId: string) => Promise<string | undefined>;
  readonly policyOf?: (organizationId: string) => Promise<
    | {
        readonly plan: OrganizationPlan;
        readonly limits: unknown;
      }
    | undefined
  >;
  /** A project's per-tenant settings from Customer access. */
  readonly tenantLimitsOf?: (projectId: string) => Promise<ProjectTenantLimits | undefined>;
  readonly onStoreUnavailable?: (event: GatewayLimiterStoreUnavailableEvent) => void;
  readonly now?: () => Date;
}

/**
 * A lease outlives the longest request the gateway waits for (the executor
 * client's 35 s deadline), so a live request never loses its slot, and a slot
 * held by a gateway instance that died is back within a minute.
 *
 * Its clock starts just before the lease is taken, not when admission began,
 * so the rate and quota round trips don't eat into it. What it doesn't cover:
 * the time after the executor answers (metering, at most two 2 s writes and a
 * 1 s read-back, then the request-log write) before the permit is released.
 * A request that outlives the TTL can lose its slot to another while still
 * running, so concurrency can briefly exceed its limit; the margin above the
 * executor deadline is what keeps that rare.
 */
const LEASE_TTL_MS = 45_000;
const OVERRIDE_CACHE_MS = 60_000;
const MAX_CACHED = 10_000;
const SWEEP_EVERY = 500;
const STORE_EVENT_INTERVAL_MS = 60_000;

/**
 * The limiter's store or the app's database couldn't answer. Only this falls
 * back to the process-local limiter: anything else thrown while admitting is
 * a bug, and admitting through a bug would hide it behind degraded limits.
 */
class LimiterStoreUnavailableError extends Error {
  constructor(cause: unknown) {
    super("The gateway limiter store is unavailable.", { cause });
    this.name = "LimiterStoreUnavailableError";
  }
}

/** Marks a failed store or database round trip as an outage, for the fallback. */
async function fromStore<T>(operation: () => Promise<T>): Promise<T> {
  try {
    return await operation();
  } catch (error) {
    throw new LimiterStoreUnavailableError(error);
  }
}

function ratePlan(requestsPerMinute: number, burst: number) {
  const emissionMs = 60_000 / requestsPerMinute;
  return { emissionMs, toleranceMs: emissionMs * Math.max(0, burst - 1) };
}

const DAY_MS = 86_400_000;

/** The UTC day a quota is counted against, and the milliseconds until it ends. */
function utcDay(at: Date) {
  const start = Math.floor(at.getTime() / DAY_MS) * DAY_MS;
  return {
    day: new Date(start).toISOString().slice(0, 10),
    endsInMs: start + DAY_MS - at.getTime(),
  };
}

function boundedSet<K, V>(map: Map<K, V>, key: K, value: V) {
  if (map.size >= MAX_CACHED) map.delete(map.keys().next().value as K);
  map.set(key, value);
}

/**
 * A bounded cache in front of a read: what `load` returns is kept for `ttlMs`
 * from `at` (for good when `Infinity`), and only when `keep` says so.
 */
function cachedFor<K, V>(ttlMs: number, keep: (value: V) => boolean = () => true) {
  const entries = new Map<K, { readonly value: V; readonly expiresAt: number }>();
  return async (key: K, at: number, load: () => Promise<V>): Promise<V> => {
    const cached = entries.get(key);
    if (cached && cached.expiresAt > at) return cached.value;
    const value = await load();
    if (keep(value)) boundedSet(entries, key, { value, expiresAt: at + ttlMs });
    return value;
  };
}

// The database module validates the whole server environment when it loads,
// so it is imported where it is used: importing a route reads no configuration.
async function database() {
  return (await import("@/db")).db;
}

async function postgresStore(): Promise<GatewayLimiterStore> {
  return (await import("./limiter-store")).postgresGatewayLimiterStore;
}

async function organizationOfProject(projectId: string) {
  const rows = await (
    await database()
  )
    .select({ organizationId: projects.organizationId })
    .from(projects)
    .where(eq(projects.id, projectId))
    .limit(1);
  return rows[0]?.organizationId;
}

/** The organisation's stored limit override (`organization_gateway_limit.limits`). */
async function organizationLimitsOverride(organizationId: string) {
  const rows = await (
    await database()
  )
    .select({ limits: organizationGatewayLimits.limits })
    .from(organizationGatewayLimits)
    .where(eq(organizationGatewayLimits.organizationId, organizationId))
    .limit(1);
  return rows[0];
}

/**
 * The organisation's plan, read like every other plan check
 * (`organization_subscription`, with the payment grace period applied), and
 * its stored limit override.
 */
async function organizationPolicy(organizationId: string) {
  const { readOrganizationPlan } = await import("@/lib/billing/organization-plan");
  const [{ plan }, override] = await Promise.all([
    readOrganizationPlan(organizationId),
    organizationLimitsOverride(organizationId),
  ]);
  return { plan, limits: override?.limits };
}

async function projectTenantLimits(projectId: string) {
  const rows = await (
    await database()
  )
    .select({
      requestsPerMinute: embedSettings.tenantRequestsPerMinute,
      dailyExecutions: embedSettings.tenantDailyExecutions,
    })
    .from(embedSettings)
    .where(eq(embedSettings.projectId, projectId))
    .limit(1);
  return rows[0];
}

/**
 * An organisation's limits before any project's tenant settings: the
 * deployment defaults with its stored override. Customer access shows these
 * as the per-tenant defaults.
 */
export async function organizationSharedGatewayLimits(
  organizationId: string,
): Promise<SharedGatewayLimits> {
  const override = await organizationLimitsOverride(organizationId);
  return applyOrganizationGatewayLimits(
    sharedGatewayLimitsFromEnvironment(process.env),
    override?.limits,
  );
}

/**
 * The gateway limiter shared by every instance, for REST and MCP.
 *
 * A request must fit, all at once, the rate of its identity, its project
 * and its organisation, and the concurrency of its identity and organisation.
 * A request made for a signed-in user must also fit that user's rate
 * and UTC-day quota within the organisation, on top of the shared limits.
 * A request scoped to a tenant must fit that tenant's rate and UTC-day
 * quota within its project, whoever makes it, so one noisy customer is
 * refused while the project's other customers keep working.
 * A refusal gives back whatever the request had already taken, so a refused
 * request costs nothing. If the store can't be reached, the process-local
 * limiter takes over and an operational event is emitted: degraded, never
 * unlimited. The fallback has no per-user or per-tenant quota; its
 * per-identity limits are what bound a caller during an outage.
 */
export function createSharedGatewayLimiter(
  options: SharedGatewayLimiterOptions = {},
): GatewayExecutionLimiter {
  let store = options.store;
  const now = options.now ?? (() => new Date());
  const organizationOf = options.organizationOf ?? organizationOfProject;
  const policyOf = options.policyOf ?? organizationPolicy;
  const tenantLimitsOf = options.tenantLimitsOf ?? projectTenantLimits;
  const onStoreUnavailable =
    options.onStoreUnavailable ??
    ((event: GatewayLimiterStoreUnavailableEvent) =>
      console.warn("Gateway limiter store unavailable; using process-local limits.", event));
  let defaults = options.defaults;
  let fallback = options.fallback;
  // A project never changes organisation, so a found answer is kept for good.
  const organizations = cachedFor<string, string | undefined>(
    Number.POSITIVE_INFINITY,
    (found) => found !== undefined,
  );
  const overrides = cachedFor<string, SharedGatewayLimits>(OVERRIDE_CACHE_MS);
  const tenantSettings = cachedFor<string, ProjectTenantLimits | undefined>(OVERRIDE_CACHE_MS);
  let admissions = 0;
  let lastStoreEventAt = Number.NEGATIVE_INFINITY;

  function deploymentDefaults() {
    defaults ??= sharedGatewayLimitsFromEnvironment(process.env);
    return defaults;
  }

  async function limitsFor(organizationId: string | undefined, at: number) {
    if (organizationId === undefined) return deploymentDefaults();
    return overrides(organizationId, at, async () => {
      const policy = await fromStore(() => policyOf(organizationId));
      return applyOrganizationGatewayLimits(
        applyPlanGatewayLimits(deploymentDefaults(), policy?.plan),
        policy?.limits,
      );
    });
  }

  /** Read only for tenant-scoped requests, and cached as long as an override. */
  function tenantSettingsFor(projectId: string, at: number) {
    return tenantSettings(projectId, at, () => fromStore(() => tenantLimitsOf(projectId)));
  }

  async function organizationFor(scope: GatewayLimiterScope, at: number) {
    if (scope.organizationId !== undefined) return scope.organizationId;
    return organizations(scope.projectId, at, () =>
      fromStore(() => organizationOf(scope.projectId)),
    );
  }

  async function acquireShared(scope: GatewayLimiterScope): Promise<CloudGatewayExecutionPermit> {
    store ??= await fromStore(postgresStore);
    const shared = store;
    const at = now();
    const organizationId = await organizationFor(scope, at.getTime());
    const organizationLimits = await limitsFor(organizationId, at.getTime());
    const limits =
      scope.tenantKey === undefined
        ? organizationLimits
        : applyProjectTenantLimits(
            organizationLimits,
            await tenantSettingsFor(scope.projectId, at.getTime()),
          );

    // Per-user limits need the organisation they are keyed by. Without one
    // (a project that no longer exists) the organisation's are skipped too.
    const userKey =
      scope.user !== undefined && organizationId !== undefined
        ? `user:${organizationId}:${scope.user.userId}`
        : undefined;
    // Project ids are globally unique, so a tenant key in one
    // organisation's project never shares a bucket with another's.
    const tenantKey =
      scope.tenantKey === undefined ? undefined : `tenant:${scope.projectId}:${scope.tenantKey}`;
    const buckets: Array<{
      key: string;
      emissionMs: number;
      toleranceMs: number;
      refusedBy?: GatewayLimitRefusal;
    }> = [
      {
        key: `rate:identity:${scope.identity}`,
        ...ratePlan(limits.identity.requestsPerMinute, limits.identity.burst),
      },
      {
        key: `rate:project:${scope.projectId}`,
        ...ratePlan(limits.project.requestsPerMinute, limits.project.burst),
      },
      ...(organizationId === undefined
        ? []
        : [
            {
              key: `rate:organization:${organizationId}`,
              ...ratePlan(limits.organization.requestsPerMinute, limits.organization.burst),
            },
          ]),
      ...(userKey === undefined
        ? []
        : [
            {
              key: `rate:${userKey}`,
              ...ratePlan(limits.user.requestsPerMinute, limits.user.burst),
              refusedBy: "user-rate" as const,
            },
          ]),
      ...(tenantKey === undefined
        ? []
        : [
            {
              key: `rate:${tenantKey}`,
              ...ratePlan(limits.tenant.requestsPerMinute, limits.tenant.burst),
              refusedBy: "tenant-rate" as const,
            },
          ]),
    ];
    const today = utcDay(at);
    const quotas: Array<{
      key: string;
      day: string;
      limit: number;
      refusedBy: GatewayLimitRefusal;
    }> = [
      ...(userKey === undefined
        ? []
        : [
            {
              key: `quota:${userKey}`,
              day: today.day,
              limit: limits.user.dailyExecutions,
              refusedBy: "user-daily-quota" as const,
            },
          ]),
      ...(tenantKey === undefined
        ? []
        : [
            {
              key: `quota:${tenantKey}`,
              day: today.day,
              limit: limits.tenant.dailyExecutions,
              refusedBy: "tenant-daily-quota" as const,
            },
          ]),
    ];

    // Independent buckets are checked in parallel: one round trip, not several.
    // Whatever was taken is given back if any bucket refuses or fails.
    const [rates, counts] = await Promise.all([
      Promise.allSettled(buckets.map((bucket) => shared.consumeRate({ ...bucket, now: at }))),
      Promise.allSettled(quotas.map((quota) => shared.consumeQuota(quota))),
    ]);
    const consumed = buckets.filter((_, index) => {
      const rate = rates[index]!;
      return rate.status === "fulfilled" && rate.value.allowed;
    });
    const counted = quotas.filter((_, index) => {
      const count = counts[index]!;
      return count.status === "fulfilled" && count.value;
    });
    const refund = () =>
      Promise.allSettled([
        ...consumed.map((bucket) => shared.refundRate(bucket)),
        ...counted.map((quota) => shared.refundQuota(quota)),
      ]).then(() => undefined);
    const failed =
      rates.find((rate) => rate.status === "rejected") ??
      counts.find((count) => count.status === "rejected");
    if (failed) {
      await refund();
      throw new LimiterStoreUnavailableError(failed.reason);
    }
    // The longest wait wins, and names the per-user or per-tenant limit if
    // one set it; on a tie the first checked does, so the user's before the tenant's.
    let refusal: { ms: number; refusedBy?: GatewayLimitRefusal } | undefined;
    rates.forEach((rate, index) => {
      if (rate.status !== "fulfilled" || rate.value.allowed) return;
      if (refusal === undefined || rate.value.retryAfterMs > refusal.ms) {
        refusal = { ms: rate.value.retryAfterMs, refusedBy: buckets[index]!.refusedBy };
      }
    });
    for (const quota of quotas) {
      if (counted.includes(quota)) continue;
      if (refusal === undefined || today.endsInMs > refusal.ms) {
        refusal = { ms: today.endsInMs, refusedBy: quota.refusedBy };
      }
    }
    if (refusal !== undefined) {
      await refund();
      return {
        allowed: false,
        retryAfterSeconds: Math.max(1, Math.ceil(refusal.ms / 1_000)),
        ...(refusal.refusedBy === undefined ? {} : { refusedBy: refusal.refusedBy }),
      };
    }

    // The lease's own clock: the rate and quota round trips above don't count
    // against its TTL.
    const leasedAt = now();
    const lease = `${randomUUID()}@${leasedAt.getTime() + LEASE_TTL_MS}`;
    const slots = [
      { key: `concurrency:identity:${scope.identity}`, max: limits.identity.maxConcurrent },
      ...(organizationId === undefined
        ? []
        : [
            {
              key: `concurrency:organization:${organizationId}`,
              max: limits.organization.maxConcurrent,
            },
          ]),
    ];
    const leases = await Promise.allSettled(
      slots.map((slot) =>
        shared.acquireLease({ key: slot.key, lease, max: slot.max, now: leasedAt }),
      ),
    );
    const held = slots.filter((_, index) => {
      const outcome = leases[index]!;
      return outcome.status === "fulfilled" && outcome.value;
    });
    const releaseHeld = () =>
      Promise.allSettled(held.map((slot) => shared.releaseLease({ key: slot.key, lease }))).then(
        () => undefined,
      );
    const failedLease = leases.find((outcome) => outcome.status === "rejected");
    if (failedLease || held.length < slots.length) {
      await Promise.all([releaseHeld(), refund()]);
      if (failedLease) throw new LimiterStoreUnavailableError(failedLease.reason);
      return { allowed: false, retryAfterSeconds: 1, busy: true };
    }

    admissions += 1;
    if (admissions % SWEEP_EVERY === 0) void shared.sweep(leasedAt).catch(() => undefined);

    let released = false;
    return {
      allowed: true,
      release(options) {
        if (released) return;
        released = true;
        // Best effort: if this fails, the lease expires on its own.
        void releaseHeld().catch(() => undefined);
        if (options?.refundQuota) {
          for (const quota of counted) void shared.refundQuota(quota).catch(() => undefined);
        }
      },
    };
  }

  return Object.freeze({
    async acquire(scope: GatewayLimiterScope) {
      try {
        return await acquireShared(scope);
      } catch (error) {
        if (!(error instanceof LimiterStoreUnavailableError)) throw error;
        const at = now().getTime();
        if (at - lastStoreEventAt >= STORE_EVENT_INTERVAL_MS) {
          lastStoreEventAt = at;
          onStoreUnavailable({
            event: "gateway_limiter_store_unavailable",
            fallback: "process-local",
          });
        }
        fallback ??= createCloudGatewayExecutionLimiter(
          gatewayExecutionLimitsFromEnvironment(process.env),
        );
        return fallback.acquire(scope.fallbackIdentity ?? scope.identity, at);
      }
    },
  });
}

let configured: GatewayExecutionLimiter | undefined;

/** The process's limiter, built on first use so importing a route reads no configuration. */
export const gatewayExecutionLimiter: GatewayExecutionLimiter = Object.freeze({
  acquire(scope: GatewayLimiterScope) {
    configured ??= createSharedGatewayLimiter();
    return configured.acquire(scope);
  },
});

let dataset: GatewayExecutionLimiter | undefined;

/**
 * What dataset executions (REST and MCP) are admitted through: the plan's
 * execution allowance (soft for a paid plan;
 * `lib/limits/execution-allowance.ts`), then this
 * process's limiter. Control calls use `gatewayExecutionLimiter` directly.
 */
export const datasetExecutionLimiter: GatewayExecutionLimiter = Object.freeze({
  async acquire(scope: GatewayLimiterScope) {
    if (!dataset) {
      const { datasetExecutionAllowance, withExecutionAllowance } =
        await import("./execution-allowance");
      dataset ??= withExecutionAllowance(gatewayExecutionLimiter, datasetExecutionAllowance());
    }
    return dataset.acquire(scope);
  },
});
