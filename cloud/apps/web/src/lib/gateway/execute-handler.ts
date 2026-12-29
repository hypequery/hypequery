import { liveSchemaHashFor } from "@/lib/client-contract/live-schema-hashes";
import type { RequestLogOrigin } from "@/lib/request-logs/failure-detail";
import { randomUUID } from "node:crypto";
import {
  validateProtocolDeploymentReleaseTarget,
  type ProtocolDeploymentReleaseTarget,
} from "@hypequery/protocol";
import { resolveDeploymentTargetAccess } from "@/lib/control-plane/access";
import { rateLimitFailure } from "@/lib/gateway/rate-limit-failure";
import { datasetExecutionLimiter } from "@/lib/limits/shared-limiter";
import { END_USER_PLAN_LIMIT_MESSAGE, PLAN_LIMIT_STATUS } from "@/lib/billing/plan-limits";
import { planUsageHeaders } from "@/lib/usage-metering/plan-usage";
import { extractGatewayBearerToken } from "@/lib/gateway-credentials/token";
import { can } from "@/lib/organizations/capabilities";
import { recordAllCustomersRead } from "@/lib/gateway/all-customers-audit";
import { createGatewayInvocationRecord } from "@/lib/request-logs/gateway-recorder";
import type { InvocationOutcome } from "@/lib/request-logs/recorder";
import type { ActiveDeploymentContract } from "@/lib/control-plane/active-contract";
import { dispatchDatasetRequest } from "@/lib/gateway/dataset-dispatch";
import { dispatchEventRequest } from "@/lib/gateway/event-dispatch";
import { ExecutorNotConfiguredError } from "@/lib/execution/executor-destination";
import { attachGatewayCorrelation } from "@/lib/gateway/response-correlation";
import { isEndUserRequest } from "@/lib/end-user-auth/request";
import { startGatewayTrace } from "@/lib/telemetry/gateway";
import { admitAndSettle, finishOnThrow, METERING_UNAVAILABLE_MESSAGE } from "./admission";
import {
  credentialCaller,
  endUserCaller,
  endUserExecutionCaller,
  memberCaller,
  sessionCaller,
  type AuthenticatedEndUser,
  type ExecutionCaller,
} from "./rest-callers";
import { gatewayError, gatewayJson, gatewayNotFound } from "./rest-response";
import { endUserFieldVisibility } from "./semantic-envelope";
import { memberDatasetAccess, NOT_A_MEMBER } from "@/lib/dataset-access/member";

/** The target a route resolved, if it is one; anything else is not found. */
function validateTarget(target: ProtocolDeploymentReleaseTarget) {
  try {
    return validateProtocolDeploymentReleaseTarget(target);
  } catch {
    return null;
  }
}

/**
 * Answers one authenticated request against the active contract.
 *
 * Dataset paths invoke the remote executor. Other paths are not published.
 */
async function dispatch({
  request,
  ids: { requestId, traceparent },
  target,
  caller: {
    projectId,
    principal,
    tenantId,
    customers,
    constraints,
    allowedDatasets,
    permissionDatasets,
    actorKind,
    actorId,
  },
  path,
  context: { readSnapshot, draftId, operation, timeoutMs },
}: {
  readonly request: Request;
  readonly ids: { readonly requestId: string; readonly traceparent: string };
  readonly target: ProtocolDeploymentReleaseTarget;
  readonly caller: ExecutionCaller;
  readonly path: readonly string[];
  readonly context: GatewayExecuteContext;
}): Promise<{ readonly response: Response; readonly outcome?: InvocationOutcome }> {
  const snapshot = await readSnapshot(target);
  if (!snapshot) {
    return {
      // The app's side: the target has nothing to serve right now.
      outcome: {
        outcomeCategory: "executor-unavailable",
        failureCode: "HQ_CLOUD_GATEWAY_NO_ACTIVE_RELEASE",
      },
      response: gatewayError(
        503,
        "HQ_CLOUD_GATEWAY_NO_ACTIVE_RELEASE",
        "No active deployment is available for this target.",
      ),
    };
  }

  const endpointPath = `/${path.join("/")}`;
  const deployment = snapshot.deployment;
  // Read for this request: a member who left a group a second ago is out. A dataset closed
  // to them isn't published at any path, as far as they can tell.
  const datasetAccess =
    actorKind === "session"
      ? await memberDatasetAccess({ projectId, userId: actorId }, deployment)
      : NOT_A_MEMBER;

  const dataset = deployment.datasets.find(
    (candidate) =>
      candidate.endpoint?.path === endpointPath &&
      !datasetAccess.closed.has(String(candidate.name)) &&
      (allowedDatasets === undefined || allowedDatasets.has(String(candidate.name))),
  );
  if (dataset) {
    let outcome: InvocationOutcome = {
      datasetName: dataset.name,
      // A draft has no activation; its release identity is logged instead.
      activationRevision: draftId ? null : snapshot.activationRevision,
      releaseIdentity: snapshot.releaseIdentity,
    };
    try {
      // AN-V3: the events route runs a funnel or retention on the same dataset.
      const run = operation === "events" ? dispatchEventRequest : dispatchDatasetRequest;
      const response = await run({
        onOutcome: (details) => {
          outcome = { ...outcome, ...details };
        },
        request,
        requestId,
        traceparent,
        projectId,
        dataset,
        activationRevision: snapshot.activationRevision,
        principal,
        tenantId,
        ...(customers === "all" ? { customers } : {}),
        constraints,
        datasetAccess,
        ...(permissionDatasets
          ? {
              fieldVisibility: endUserFieldVisibility(
                deployment.datasets,
                permissionDatasets,
                String(dataset.name),
              ),
            }
          : {}),
        ...(draftId ? { draftId } : {}),
        ...(timeoutMs === undefined ? {} : { timeoutMs }),
        ...(request.headers.has("x-hypequery-client-schema")
          ? schemaCheck(
              liveSchemaHashFor(snapshot.releaseIdentity, deployment, String(dataset.name)),
            )
          : {}),
      });
      return {
        response,
        outcome,
      };
    } catch (error) {
      // Configuration, not execution: no pool is set up. Distinct from the
      // executor being unreachable, which the client reports as a closed
      // failure rather than throwing.
      if (error instanceof ExecutorNotConfiguredError) {
        return {
          outcome: {
            ...outcome,
            outcomeCategory: "configuration-invalid",
            failureCode: error.code,
          },
          response: gatewayError(
            503,
            "HQ_CLOUD_EXECUTOR_NOT_CONFIGURED",
            "This dataset is published but no execution service is configured yet.",
          ),
        };
      }
      throw error;
    }
  }

  return {
    outcome: { outcomeCategory: "not-found", failureCode: "HQ_CLOUD_GATEWAY_NOT_FOUND" },
    response: gatewayError(
      404,
      "HQ_CLOUD_GATEWAY_NOT_FOUND",
      "No dataset is published at this path.",
    ),
  };
}

/** What a route resolved: the target, how to read the contract it serves, and the draft if any. */
export interface GatewayExecuteContext {
  readonly target: ProtocolDeploymentReleaseTarget;
  readonly readSnapshot: (
    target: ProtocolDeploymentReleaseTarget,
  ) => Promise<ActiveDeploymentContract | undefined>;
  readonly draftId?: string;
  /** AN-V3: set by the events route, for a funnel or retention (`event-dispatch.ts`). */
  readonly operation?: "events";
  /**
   * A longer executor deadline for background work. Only the app's own
   * code sets it (dashboard tiles, through `memberRunQuery`); no route reads it
   * from a request.
   */
  readonly timeoutMs?: number;
}

export async function handleExecuteRequest(
  request: Request,
  path: string[],
  executeContext: GatewayExecuteContext,
) {
  const target = validateTarget(executeContext.target);
  if (!target) return gatewayNotFound();
  const authorization = request.headers.get("authorization");
  const caller = /^Bearer\s+hqgw_/i.test(authorization ?? "")
    ? await credentialCaller(request, path, target, extractGatewayBearerToken(authorization))
    : isEndUserRequest(request)
      ? await endUserCaller(request, path, target, executeContext.draftId)
      : await sessionCaller(request, target);
  if (caller instanceof Response) return caller;
  return executeAs(request, path, executeContext, target, caller);
}

/**
 * Runs one dataset request as a member the caller has already authenticated:
 * a browser session, a management token or a connector grant. The
 * member's live access to the target is checked here, and they get the same
 * principal, limits, metering and request log as on their own session. Never
 * a tenant: a header naming one is ignored, so a member can't select a
 * customer through this path.
 *
 * `options.customers` asks for every customer of a tenant-scoped dataset
 * (decision 0022). Only the app's own code passes it, never anything from the
 * request, and only a member who holds `data:all-customers` gets it.
 */
export async function handleMemberExecuteRequest(
  request: Request,
  path: string[],
  executeContext: GatewayExecuteContext,
  member: { readonly userId: string },
  options: {
    readonly customers?: "all";
    /** The app screen that asked, e.g. a dashboard tile; Logs names it. */
    readonly origin?: RequestLogOrigin;
  } = {},
) {
  const target = validateTarget(executeContext.target);
  if (!target) return gatewayNotFound();
  const access = await resolveDeploymentTargetAccess(
    { kind: "session", userId: member.userId },
    target,
  );
  if (!access) return gatewayNotFound();
  // Before a rate limit, a log entry or an audit event could tell a closed dataset from one
  // that isn't there. `dispatch` checks again as it runs, and is what enforces it.
  const snapshot = await executeContext.readSnapshot(target);
  if (snapshot) {
    const { closed } = await memberDatasetAccess(
      { projectId: access.projectId, userId: member.userId },
      snapshot.deployment,
    );
    const endpointPath = `/${path.join("/")}`;
    if (
      snapshot.deployment.datasets.some(
        (dataset) => dataset.endpoint?.path === endpointPath && closed.has(String(dataset.name)),
      )
    )
      return gatewayNotFound();
  }
  if (options.customers === "all" && !can(access.role, "data:all-customers"))
    return gatewayError(
      403,
      "HQ_CLOUD_GATEWAY_ALL_CUSTOMERS_FORBIDDEN",
      "Your role can't see every customer's data.",
    );
  if (options.customers === "all") void recordAllCustomersRead(access.projectId, member.userId);
  return executeAs(
    request,
    path,
    executeContext,
    target,
    {
      ...memberCaller(member.userId, access),
      tenantId: undefined,
      ...(options.customers === "all" ? { customers: "all" as const } : {}),
      constraints: [],
      allowedDatasets: undefined,
      permissionDatasets: undefined,
      fallbackLimiterIdentity: undefined,
      endUserSubject: undefined,
    },
    options.origin,
  );
}

/**
 * Runs one dataset request as an end user the app has already authenticated:
 * the managed assistant's queries for MCP's `ask`, whose connection may
 * be a tenant sign-in that REST doesn't take. The same caller as their own
 * REST query (`endUserExecutionCaller`): permission set, constraints, their
 * own limiter bucket, the tenant's limits, metering and request log. Never on
 * a draft.
 */
export async function handleEndUserExecuteRequest(
  request: Request,
  path: string[],
  executeContext: GatewayExecuteContext,
  endUser: AuthenticatedEndUser,
) {
  const target = validateTarget(executeContext.target);
  if (!target || executeContext.draftId) return gatewayNotFound();
  return executeAs(request, path, executeContext, target, endUserExecutionCaller(endUser));
}

async function executeAs(
  request: Request,
  path: readonly string[],
  executeContext: GatewayExecuteContext,
  target: ProtocolDeploymentReleaseTarget,
  caller: ExecutionCaller,
  origin?: RequestLogOrigin,
) {
  const { tenantId, customers, limiterIdentity, fallbackLimiterIdentity, projectId } = caller;
  const requestId = randomUUID();
  // The caller's traceparent continues into the app; the request id stays ours.
  const trace = startGatewayTrace({
    transport: "rest",
    requestId,
    projectId,
    draft: Boolean(executeContext.draftId),
    incomingTraceparent: request.headers.get("traceparent"),
  });
  const correlated = (response: Response) => {
    attachGatewayCorrelation(response, { requestId, traceparent: trace.traceparent });
    return response;
  };
  return trace.run(
    async () => {
      const invocation = createGatewayInvocationRecord(
        {
          requestId,
          traceId: trace.traceId,
          projectId,
          transport: "rest",
          // AN-V3: a funnel or retention on the events route is its own operation.
          operation: executeContext.operation === "events" ? "event-query" : "dataset-query",
          method: request.method,
          path: `/${path.join("/")}`,
          cacheStatus: "not-applicable",
          actorKind: caller.actorKind,
          actorId: caller.actorId,
          tenantId,
          ...(customers === "all" ? { allCustomers: true } : {}),
          ...(executeContext.draftId ? { draftId: executeContext.draftId } : {}),
          ...(origin ? { origin } : {}),
        },
        { endUserSubject: caller.endUserSubject },
      );
      // Every request that got a record ends it, however it ends, so request
      // history and the active-records gauge never leak one.
      return finishOnThrow(invocation, () =>
        // A burst waits for a free slot; rate and quota limits still refuse at once.
        admitAndSettle<Response>({
          limiter: datasetExecutionLimiter,
          scope: {
            projectId,
            identity: limiterIdentity,
            ...(fallbackLimiterIdentity ? { fallbackIdentity: fallbackLimiterIdentity } : {}),
            // A tenant's own rate and daily quota, whoever calls for it.
            ...(tenantId === undefined ? {} : { tenantKey: tenantId }),
          },
          signal: request.signal,
          invocation,
          refused: async (permit) => {
            // The plan's allowance, or a paid plan's monthly cap past its
            // soft allowance: a 402 with its own code, which no retry fixes.
            // An end user isn't told about the provider's plan (END_USER_PLAN_LIMIT_MESSAGE).
            const failure = permit.plan
              ? {
                  code: permit.plan.code,
                  message:
                    caller.endUserSubject === undefined
                      ? permit.plan.message
                      : END_USER_PLAN_LIMIT_MESSAGE,
                }
              : rateLimitFailure(permit.refusedBy);
            // `busy`: every concurrency slot stayed taken for the whole wait. Unlike a
            // rate or quota refusal, another try soon may be admitted, so a dashboard
            // tile waits and asks again rather than showing it.
            const busy = !permit.plan && permit.busy ? { busy: true } : {};
            const response = correlated(
              permit.plan
                ? gatewayJson({ error: failure }, PLAN_LIMIT_STATUS)
                : gatewayJson({ error: { ...failure, ...busy } }, 429, {
                    "Retry-After": String(permit.retryAfterSeconds),
                  }),
            );
            // Which allowance ran out, so Logs can say so.
            await invocation.finish(response, {
              outcomeCategory: "gateway-capacity",
              failureCode: failure.code,
            });
            return response;
          },
          // Settled from what the caller finally receives, including a metering
          // failure that replaces the response.
          run: async (finish) => {
            let response: Response;
            let outcome: InvocationOutcome | undefined;
            try {
              ({ response, outcome } = await dispatch({
                request,
                ids: { requestId, traceparent: trace.traceparent },
                target,
                caller,
                path,
                context: executeContext,
              }));
            } catch {
              console.error("Gateway operation failed.", {
                code: "HQ_CLOUD_GATEWAY_DISPATCH_FAILED",
                requestId,
              });
              outcome = {
                outcomeCategory: "unexpected-internal-failure",
                failureCode: "HQ_CLOUD_RUNTIME_UNAVAILABLE",
              };
              response = gatewayError(
                503,
                "HQ_CLOUD_RUNTIME_UNAVAILABLE",
                "The active deployment could not be read.",
              );
            }
            const usage = await finish(correlated(response), outcome);
            // Past a paid plan's allowance the query is still served, metered
            // as overage, and its caller warned. Never set for an
            // embedded end user: `finish` reports no usage for one.
            if (usage) {
              for (const [name, value] of Object.entries(planUsageHeaders(usage))) {
                response.headers.set(name, value);
              }
            }
            return response;
          },
          meteringUnavailable: (error) =>
            correlated(
              gatewayError(503, error.code, METERING_UNAVAILABLE_MESSAGE, { "Retry-After": "1" }),
            ),
        }),
      );
    },
    (response) => response.status,
  );
}

/** The client-schema check's input: none when the release can't be exported (`liveSchemaHashFor`). */
const schemaCheck = (hash: string | null | undefined) =>
  hash === undefined ? {} : { liveSchemaHash: hash };
