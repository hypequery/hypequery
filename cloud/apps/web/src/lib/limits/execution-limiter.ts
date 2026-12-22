import type { PlanLimitRefusal } from "@/lib/billing/plan-limits";
import {
  gatewayExecutionLimitsFromEnvironment,
  LOCAL_GATEWAY_EXECUTION_LIMITS,
  type GatewayExecutionLimits,
} from "@/lib/config/gateway-limits";

export type CloudGatewayExecutionPermit =
  | {
      readonly allowed: true;
      /**
       * Frees the request's concurrency slots. `refundQuota` also gives back
       * the user's and tenant's daily-quota admissions, for failures on
       * the app's side.
       */
      readonly release: (options?: { readonly refundQuota?: boolean }) => void;
    }
  | {
      readonly allowed: false;
      readonly retryAfterSeconds: number;
      /**
       * Set when the request was refused by a signed-in user's own allowance
       * or its tenant's rather than a shared one, so the caller
       * can say so.
       */
      readonly refusedBy?: GatewayLimitRefusal;
      /**
       * No concurrency slot was free: one frees up as soon as a running query
       * ends, so a caller may wait for it (`acquireWithWait`). Rate and quota
       * refusals leave this unset; waiting can't help them.
       */
      readonly busy?: true;
      /**
       * Set when the organisation's plan refused the execution, not a
       * safety limit: answered with a 402 and its own code, never retried.
       * `retryAfterSeconds` is then the time until a monthly allowance
       * renews, or 0 for a trial's totals, which never do.
       */
      readonly plan?: PlanLimitRefusal;
    };

/** Which per-user or per-tenant limit refused a request: its rate, or its UTC-day quota. */
export type GatewayLimitRefusal =
  "user-rate" | "user-daily-quota" | "tenant-rate" | "tenant-daily-quota";

type IdentityState = {
  count: number;
  inFlight: number;
  windowStartedAt: number;
};

export type CloudGatewayExecutionLimiterOptions = Partial<GatewayExecutionLimits>;

export interface CloudGatewayExecutionLimiter {
  acquire(identity: string, now?: number): CloudGatewayExecutionPermit;
}

/** Identities kept before idle ones are swept, so the map cannot grow without bound. */
const MAX_TRACKED_IDENTITIES = 10_000;

/**
 * One rate and concurrency bucket per caller, shared by REST and MCP.
 *
 * Project ids are globally unique, so the project and the actor are
 * enough: one credential or one user in one project is one bucket whichever
 * surface they call through.
 */
export function gatewayLimiterIdentity(
  projectId: string,
  actor:
    | { readonly kind: "credential"; readonly credentialId: string }
    | { readonly kind: "session"; readonly userId: string }
    /** One end user behind an embed token: one noisy user can't drain their customer's bucket. */
    | { readonly kind: "embed"; readonly credentialId: string; readonly subject: string },
): string {
  switch (actor.kind) {
    case "credential":
      return ["credential", projectId, actor.credentialId].join(":");
    case "session":
      return ["session", projectId, actor.userId].join(":");
    case "embed":
      return ["embed", projectId, actor.credentialId, actor.subject].join(":");
  }
}

/**
 * A process-local safety valve in front of the executor.
 *
 * This is the shared limiter's fallback only: it takes over when
 * the limiter store can't be reached, so an outage degrades to per-instance
 * limits rather than to none. See `shared-limiter.ts`.
 */
export function createCloudGatewayExecutionLimiter(
  options: CloudGatewayExecutionLimiterOptions = {},
): CloudGatewayExecutionLimiter {
  const maxConcurrentGlobal =
    options.maxConcurrentGlobal ?? LOCAL_GATEWAY_EXECUTION_LIMITS.maxConcurrentGlobal;
  const maxConcurrentPerIdentity =
    options.maxConcurrentPerIdentity ?? LOCAL_GATEWAY_EXECUTION_LIMITS.maxConcurrentPerIdentity;
  const maxRequestsPerWindow =
    options.maxRequestsPerWindow ?? LOCAL_GATEWAY_EXECUTION_LIMITS.maxRequestsPerWindow;
  const windowMs = options.windowMs ?? LOCAL_GATEWAY_EXECUTION_LIMITS.windowMs;
  const identities = new Map<string, IdentityState>();
  let globalInFlight = 0;

  /** Drops identities with nothing running whose window has already expired. */
  function sweep(now: number) {
    for (const [identity, state] of identities) {
      if (state.inFlight === 0 && now - state.windowStartedAt >= windowMs) {
        identities.delete(identity);
      }
    }
  }

  function acquire(identity: string, now = Date.now()): CloudGatewayExecutionPermit {
    if (identities.size >= MAX_TRACKED_IDENTITIES && !identities.has(identity)) sweep(now);
    let state = identities.get(identity);
    if (!state) {
      state = { count: 0, inFlight: 0, windowStartedAt: now };
      identities.set(identity, state);
    } else if (now - state.windowStartedAt >= windowMs) {
      state.count = 0;
      state.windowStartedAt = now;
    }

    const remainingWindowMs = Math.max(1, windowMs - (now - state.windowStartedAt));
    if (state.count >= maxRequestsPerWindow) {
      return {
        allowed: false,
        retryAfterSeconds: Math.ceil(remainingWindowMs / 1_000),
      };
    }
    if (state.inFlight >= maxConcurrentPerIdentity || globalInFlight >= maxConcurrentGlobal) {
      return { allowed: false, retryAfterSeconds: 1, busy: true };
    }

    state.count += 1;
    state.inFlight += 1;
    globalInFlight += 1;
    let released = false;

    return {
      allowed: true,
      release() {
        if (released) return;
        released = true;
        state.inFlight -= 1;
        globalInFlight -= 1;
      },
    };
  }

  return Object.freeze({ acquire });
}

let configured: CloudGatewayExecutionLimiter | undefined;

/**
 * @deprecated Use `gatewayExecutionLimiter` from `./shared-limiter`, which is
 * shared across gateway instances. This process-local instance remains for the
 * fallback path and existing imports.
 */
export const cloudGatewayExecutionLimiter: CloudGatewayExecutionLimiter = Object.freeze({
  acquire(identity: string, now?: number) {
    configured ??= createCloudGatewayExecutionLimiter(
      gatewayExecutionLimitsFromEnvironment(process.env),
    );
    return configured.acquire(identity, now);
  },
});
