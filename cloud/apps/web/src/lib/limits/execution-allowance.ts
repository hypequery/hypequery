import type { CloudGatewayExecutionPermit } from "./execution-limiter";
import type { GatewayExecutionLimiter, GatewayLimiterScope } from "./shared-limiter";
import type { OrganizationPlanAssignment } from "@/lib/billing/organization-plan";
import type { OrganizationPlan, PlanAllowances } from "@/lib/billing/plan-catalog";
import type { BillablePlan } from "@/lib/usage-metering/plan-usage";
import {
  allowanceWindow,
  planLimitRefusal,
  trialHasEnded,
  type PlanLimitRefusal,
} from "@/lib/billing/plan-limits";

/**
 * The plan's execution allowance on the gateway's hot path (decision
 * 0014 §7 amended 2026-11-20), for REST and MCP dataset executions alike. It
 * is commercial, and checked before (and apart from) decision 0010's safety
 * limits, so a refused request takes no rate or quota.
 *
 * Each instance reads an organisation's count and keeps it for a short
 * while, counting the executions it admits meanwhile. When those would reach
 * the limit it reads the count again before admitting more. What can pass the
 * limit is what other instances admit inside one cache window, plus requests
 * already running when it is reached (see `docs/usage-metering.md`).
 *
 * Where the count comes from:
 * - a trial's all-time total from the usage ledger (`usage_meter_event`),
 *   counted only up to the allowance, so an organisation that lapsed to the
 *   trial after months on a paid plan costs no more to read than one that
 *   never left it;
 * - a paid plan's month from `organization_execution_month`, the counter the
 *   ledger write keeps in step (one primary-key read, where counting the
 *   ledger would scan up to 100M rows a month on Scale).
 *
 * A trial refuses at its allowance, totals that never reset. A paid plan's
 * monthly allowance is soft with `overage: "serve"` (what the gateway
 * uses): past it executions are served and metered as overage, and only the
 * plan's `monthlyExecutionCap` refuses (`HQ_CLOUD_PLAN_EXECUTION_CAP_REACHED`).
 *
 * A trial whose days are over is refused with
 * `HQ_CLOUD_PLAN_TRIAL_ENDED` whatever its count, and a standing read before
 * the trial ends is never kept past that moment.
 */

/** How long a count is kept while the organisation is well inside its allowance. */
export const ROOMY_CACHE_MS = 60_000;
/** How long it is kept within `NEAR_FRACTION` of the allowance. */
export const NEAR_CACHE_MS = 5_000;
/** How long a refusal is kept: only an upgrade or a new month lifts it. */
export const REFUSED_CACHE_MS = 30_000;
const NEAR_FRACTION = 0.1;
const MAX_CACHED = 10_000;

type Standing = {
  readonly plan: OrganizationPlan;
  readonly allowances: PlanAllowances;
  readonly refusal: PlanLimitRefusal | null;
  /** Executions left when read; Infinity without an allowance. */
  readonly remaining: number;
  readonly expiresAt: number;
  /** Executions this instance admitted since the read. */
  admitted: number;
};

export type ExecutionAllowanceOptions = {
  readonly organizationOf?: (projectId: string) => Promise<string | undefined>;
  readonly planOf?: (
    organizationId: string,
    now: Date,
  ) => Promise<Pick<OrganizationPlanAssignment, "plan" | "allowances" | "trialEndsAt">>;
  /**
   * Billable executions in `[from, until)`: all time (both bounds null) for a
   * trial, one UTC month otherwise. Only whether it reaches `atMost` matters,
   * so a count may stop there.
   */
  readonly executionsUsed?: (
    organizationId: string,
    from: Date | null,
    until: Date | null,
    atMost: number,
  ) => Promise<number>;
  /**
   * What a paid plan does past its monthly allowance: `serve` (the
   * gateway's) meters overage and refuses only at `monthlyExecutionCap`;
   * `block` refuses at the allowance. A trial always blocks.
   */
  readonly overage?: "block" | "serve";
  readonly now?: () => Date;
  readonly onReadFailed?: (error: unknown) => void;
};

export interface ExecutionAllowance {
  /** The plan's refusal for one more execution, or null; `organizationId` when known. */
  check(
    scope: Pick<GatewayLimiterScope, "projectId" | "organizationId">,
  ): Promise<{ readonly refusal: PlanLimitRefusal | null; readonly organizationId?: string }>;
  /** Counts an execution admitted after `check`, until the next ledger read. */
  admitted(organizationId: string): void;
  /**
   * The plan the project's organisation was last admitted under, from this
   * instance's cache and without a query: what the ledger write counts
   * overage against. Undefined when nothing is cached.
   */
  billablePlan(projectId: string): BillablePlan | undefined;
}

async function database() {
  return (await import("@/db")).db;
}

async function organizationOfProject(projectId: string) {
  const [{ eq }, { projects }] = await Promise.all([import("drizzle-orm"), import("@/db/schema")]);
  const rows = await (
    await database()
  )
    .select({ organizationId: projects.organizationId })
    .from(projects)
    .where(eq(projects.id, projectId))
    .limit(1);
  return rows[0]?.organizationId;
}

async function readPlan(organizationId: string, now: Date) {
  return (await import("@/lib/billing/organization-plan")).readOrganizationPlan(
    organizationId,
    now,
  );
}

/**
 * A month from the counter (one primary-key read); all time from the ledger,
 * counted no further than `atMost` so the scan is bounded by the trial's
 * allowance whatever the organisation ran before.
 */
async function executionsSoFar(
  organizationId: string,
  from: Date | null,
  until: Date | null,
  atMost: number,
) {
  const store = await import("@/lib/usage-metering/store");
  if (from !== null && until !== null) {
    return store.monthExecutions(organizationId, from.toISOString().slice(0, 10));
  }
  return store.ledgerExecutionsAtMost(organizationId, atMost);
}

export function createExecutionAllowance(
  options: ExecutionAllowanceOptions = {},
): ExecutionAllowance {
  const organizationOf = options.organizationOf ?? organizationOfProject;
  const planOf = options.planOf ?? readPlan;
  const executionsUsed = options.executionsUsed ?? executionsSoFar;
  const overage = options.overage ?? "block";
  const now = options.now ?? (() => new Date());
  const onReadFailed =
    options.onReadFailed ??
    ((error: unknown) =>
      console.error("Plan execution allowance unreadable; admitting.", {
        name: (error as Error)?.name,
      }));
  // A project never changes organisation, so a found answer is kept for good.
  const organizations = new Map<string, string>();
  const standings = new Map<string, Standing>();

  function remember<V>(map: Map<string, V>, key: string, value: V) {
    if (map.size >= MAX_CACHED && !map.has(key)) map.delete(map.keys().next().value as string);
    map.set(key, value);
  }

  async function load(organizationId: string, at: Date): Promise<Standing> {
    const { plan, allowances, trialEndsAt } = await planOf(organizationId, at);
    if (trialHasEnded(trialEndsAt, at)) {
      return {
        plan,
        allowances,
        refusal: planLimitRefusal("trialEnded", plan, allowances, at),
        remaining: 0,
        expiresAt: at.getTime() + REFUSED_CACHE_MS,
        admitted: 0,
      };
    }
    // Past a paid plan's allowance the gateway serves overage, so only its cap refuses.
    const soft = overage === "serve" && allowances.period === "month";
    const limit = soft ? allowances.monthlyExecutionCap : allowances.executions;
    const { from, until } = allowanceWindow(allowances.period, at);
    // A new month, or the trial's end, starts with a fresh read, whatever the cache window.
    const capped = (ms: number) =>
      Math.min(at.getTime() + ms, until?.getTime() ?? Infinity, trialEndsAt?.getTime() ?? Infinity);
    if (limit === null) {
      return {
        plan,
        allowances,
        refusal: null,
        remaining: Infinity,
        expiresAt: capped(ROOMY_CACHE_MS),
        admitted: 0,
      };
    }
    const used = await executionsUsed(organizationId, from, until, limit);
    const remaining = limit - used;
    if (remaining <= 0) {
      return {
        plan,
        allowances,
        refusal: planLimitRefusal(soft ? "executionCap" : "executions", plan, allowances, at),
        remaining: 0,
        expiresAt: capped(REFUSED_CACHE_MS),
        admitted: 0,
      };
    }
    const near = remaining <= limit * NEAR_FRACTION;
    return {
      plan,
      allowances,
      refusal: null,
      remaining,
      expiresAt: capped(near ? NEAR_CACHE_MS : ROOMY_CACHE_MS),
      admitted: 0,
    };
  }

  return Object.freeze({
    async check(scope: Pick<GatewayLimiterScope, "projectId" | "organizationId">) {
      try {
        let organizationId = scope.organizationId ?? organizations.get(scope.projectId);
        if (organizationId === undefined) {
          organizationId = await organizationOf(scope.projectId);
          // A project that no longer exists is refused later, by what serves it.
          if (organizationId === undefined) return { refusal: null };
          remember(organizations, scope.projectId, organizationId);
        }
        const at = now();
        let standing = standings.get(organizationId);
        if (
          !standing ||
          standing.expiresAt <= at.getTime() ||
          (standing.refusal === null && standing.admitted >= standing.remaining)
        ) {
          standing = await load(organizationId, at);
          remember(standings, organizationId, standing);
        }
        return { refusal: standing.refusal, organizationId };
      } catch (error) {
        // Unreadable means the database is down, when the ledger write that
        // bills the execution fails too (`HQ_CLOUD_METERING_UNAVAILABLE`).
        onReadFailed(error);
        return { refusal: null };
      }
    },
    admitted(organizationId: string) {
      const standing = standings.get(organizationId);
      if (standing) standing.admitted += 1;
    },
    billablePlan(projectId: string) {
      const organizationId = organizations.get(projectId);
      const standing = organizationId === undefined ? undefined : standings.get(organizationId);
      if (!standing) return undefined;
      return {
        plan: standing.plan,
        includedExecutions:
          standing.allowances.period === "month" ? standing.allowances.executions : null,
      };
    },
  });
}

let gatewayAllowance: ExecutionAllowance | undefined;

/**
 * The process's allowance for dataset executions, REST and MCP: soft for a
 * paid plan, a hard stop for the trial. Built on first use, so
 * importing it reads no configuration.
 */
export function datasetExecutionAllowance(): ExecutionAllowance {
  gatewayAllowance ??= createExecutionAllowance({ overage: "serve" });
  return gatewayAllowance;
}

/** A refused permit for a plan refusal; `retryAfterSeconds` is 0 for a trial. */
export function planRefusedPermit(
  refusal: PlanLimitRefusal,
  at: Date,
): Extract<CloudGatewayExecutionPermit, { allowed: false }> {
  return {
    allowed: false,
    retryAfterSeconds: refusal.resetsAt
      ? Math.max(1, Math.ceil((refusal.resetsAt.getTime() - at.getTime()) / 1_000))
      : 0,
    plan: refusal,
  };
}

/**
 * `limiter` with the plan's execution allowance in front: what dataset
 * executions are admitted through. Control calls (minting tokens, analysis
 * writes) use the bare limiter, since they execute nothing.
 */
export function withExecutionAllowance(
  limiter: GatewayExecutionLimiter,
  allowance: ExecutionAllowance,
  now: () => Date = () => new Date(),
): GatewayExecutionLimiter {
  return Object.freeze({
    async acquire(scope: GatewayLimiterScope) {
      const { refusal, organizationId } = await allowance.check(scope);
      if (refusal) return planRefusedPermit(refusal, now());
      const permit = await limiter.acquire(
        organizationId === undefined || scope.organizationId !== undefined
          ? scope
          : { ...scope, organizationId },
      );
      if (permit.allowed && organizationId !== undefined) allowance.admitted(organizationId);
      return permit;
    },
  });
}
