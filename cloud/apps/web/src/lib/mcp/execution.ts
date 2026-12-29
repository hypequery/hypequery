import { randomUUID } from "node:crypto";
import { recordAllCustomersRead } from "@/lib/gateway/all-customers-audit";
import type { CloudSemanticExecutionPrincipal } from "@hypequery-app/execution-contract";
import { DEFAULT_QUERY_LIMIT, type MCPToolExecutor } from "@hypequery/mcp";
import { PROTOCOL_SEMANTIC_FAILURE_MESSAGES } from "@hypequery/protocol";
import { ExecutorNotConfiguredError } from "@/lib/execution/executor-destination";
import { type ExecutorClientDependencies } from "@/lib/execution/executor-client";
import { invokeExecutionServiceShared } from "@/lib/execution/inflight-executions";
import { datasetExecutionLimiter, type GatewayExecutionLimiter } from "@/lib/limits/shared-limiter";
import { END_USER_PLAN_LIMIT_MESSAGE, PLAN_LIMIT_STATUS } from "@/lib/billing/plan-limits";
import {
  admitAndSettle,
  finishOnThrow,
  METERING_UNAVAILABLE_MESSAGE,
} from "@/lib/gateway/admission";
import { protocolFilters } from "@/lib/gateway/flat-filters";
import { endUserFieldVisibility, semanticEnvelope } from "@/lib/gateway/semantic-envelope";
import { rateLimitFailure } from "@/lib/gateway/rate-limit-failure";
import { refusedQueryFields } from "@/lib/gateway/request-fields";
import { semanticFailureHttpStatus } from "@/lib/gateway/semantic-failure-status";
import type { GatewayInvocation } from "@/lib/gateway/admission";
import type { InvocationOutcome } from "@/lib/request-logs/recorder";
import { planUsageMeta, type PlanUsage } from "@/lib/usage-metering/plan-usage";
import type { RequestLogOperation } from "@/lib/request-logs/model";
import type { RequestLogOutcomeCategory } from "@/lib/request-logs/outcome";
import { startGatewayTrace, type GatewayTrace } from "@/lib/telemetry/gateway";
import type { McpTenantRemedy } from "./authorization";
import type { AnyDataset } from "@/lib/contracts";
import type { DatasetAccess } from "@/lib/dataset-access/member";
import type { EmbedPermissionSetDatasets } from "@/lib/embed-access/types";
import type { EmbedConstraint } from "@/lib/embed-tokens/constraints";
import { chooseChart, type DatasetShape } from "@/lib/analyses/chart-rules";
import { tenantRequiredMessage } from "./tenant-required";
import { checkOrderBy, describeInvalidOperation } from "./query-input";
import { hostedToolError } from "./tool-errors";

/** What an MCP tool call is logged as; refusals before any tool are `access`. */
type McpToolOperation = Exclude<RequestLogOperation, "access" | "event-query">;

type ToolResult = Awaited<ReturnType<MCPToolExecutor["callTool"]>>;

/** The discovery tools logged in request history, and as what. */
const DISCOVERY_OPERATIONS: Readonly<Record<string, McpToolOperation>> = {
  list_datasets: "dataset-list",
  get_dataset_schema: "dataset-schema",
};

/** How a discovery tool error is logged: Core's error code, in the gateway's vocabulary. */
function discoveryFailure(result: ToolResult): {
  readonly status: number;
  readonly outcomeCategory: RequestLogOutcomeCategory;
  readonly failureCode: string | null;
} {
  const error = (result.structuredContent as { error?: { code?: unknown } } | undefined)?.error;
  const code = typeof error?.code === "string" ? error.code.slice(0, 128) : null;
  switch (code) {
    case "MCP_NOT_FOUND":
      return { status: 404, outcomeCategory: "not-found", failureCode: code };
    case "MCP_INVALID_ARGUMENTS":
    case "MCP_UNKNOWN_TOOL":
    case null:
      return { status: 400, outcomeCategory: "input-invalid", failureCode: code };
    case "MCP_CATALOG_TOO_LARGE":
    case "MCP_RESULT_TOO_LARGE":
      return { status: 413, outcomeCategory: "budget-exceeded", failureCode: code };
    default:
      return { status: 500, outcomeCategory: "unexpected-internal-failure", failureCode: code };
  }
}

/**
 * Where a hosted tool result names the request that produced it:
 * the same ID as its request-history row, so a disputed answer can be found
 * in the app (`logs.get`). In `_meta`, beside the catalog's own provenance keys,
 * so the result a model reads is unchanged.
 */
export const MCP_REQUEST_ID_META_KEY = "com.hypequery/requestId";

/**
 * The chart the app's chat would draw for a successful `query_dataset` (decision
 * 0015 §5's rules, `chooseChart`): its type and which result columns go on
 * each axis. In `_meta`, not in the result Core's output schema closes, so a
 * client's UI can draw it while the text the model reads is unchanged.
 */
export const MCP_CHART_META_KEY = "com.hypequery/chart";

/** Only string arrays: an argument the executor accepted, never another shape. */
const names = (value: unknown): string[] | undefined =>
  Array.isArray(value) && value.every((item) => typeof item === "string") ? value : undefined;

/** The chart for a query's arguments, with the dataset's labels and formats when known. */
export function chartHint(input: Record<string, unknown>, shape?: DatasetShape) {
  const dimensions = names(input.dimensions);
  const measures = names(input.measures);
  return chooseChart(
    {
      ...(dimensions ? { dimensions } : {}),
      ...(measures ? { measures } : {}),
      ...(typeof input.grain === "string" ? { by: input.grain } : {}),
    },
    undefined,
    shape,
  );
}

function withRequestId(result: ToolResult, requestId: string): ToolResult {
  const stamped = { ...result, _meta: { ...result._meta, [MCP_REQUEST_ID_META_KEY]: requestId } };
  if (!result.isError) return stamped;
  // An error also names its request where the agent reads it: the server's
  // instructions tell it to pass the requestId on, and many clients show only
  // the text, never `_meta` or `structuredContent`.
  const structured = result.structuredContent as { error?: Record<string, unknown> } | undefined;
  return {
    ...stamped,
    content: result.content.map((part) =>
      part.type === "text" ? { ...part, text: `${part.text} (requestId: ${requestId})` } : part,
    ),
    ...(structured?.error
      ? { structuredContent: { ...structured, error: { ...structured.error, requestId } } }
      : {}),
  };
}

/** Ends a query's request-history record, noting the outcome it is settled by. */
type FinishInvocation = (
  response: Response,
  outcome: InvocationOutcome,
) => Promise<PlanUsage | null | void>;

/** A failure as Core's MCP tool error; the gateway's own code stays in the request log. */
const errorResult = hostedToolError;

/**
 * A request-history record. A billable success's `finish` reports the
 * organisation's plan usage (`createGatewayInvocationRecord`).
 */
type InvocationRecord = GatewayInvocation;

/** What one hosted MCP request runs as. */
export interface RemoteMcpContext {
  readonly activationRevision: string;
  /** Set only by a draft route; live traffic never carries it. */
  readonly draftId?: string;
  readonly principal: CloudSemanticExecutionPrincipal;
  readonly tenantId?: string;
  /**
   * Tenant-scoped datasets this member reads across every customer (decision
   * 0022): set only for the member connector, never with a tenant or an end user.
   */
  readonly allCustomersDatasets?: ReadonlySet<string>;
  /** The datasets this caller may use, read for this request (`lib/dataset-access`). */
  readonly datasetAccess: DatasetAccess;
  /** How a caller without a tenant could get one, named in a tenant-required error. */
  readonly tenantRemedy?: McpTenantRemedy;
  readonly signal?: AbortSignal;
  /**
   * The caller's gateway bucket, shared with REST (`gatewayLimiterIdentity`).
   * Only `query_dataset` spends it: discovery never reaches the executor.
   */
  readonly limiterIdentity: string;
  /**
   * The bucket to spend when the shared limiter is unavailable and the
   * in-process fallback admits instead: the credential an end user acts
   * under, so its own ceiling still holds.
   */
  readonly fallbackLimiterIdentity?: string;
  /** The project the caller was authenticated against, and its requests count against. */
  readonly projectId: string;
  /** The MCP request's `traceparent`, continued when no platform span is active. */
  readonly incomingTraceparent?: string | null;
  /**
   * The signed-in user the call is made for (OAuth grant or the app's session),
   * whose per-user rate and daily quota it also spends. Absent for API keys.
   */
  readonly user?: { readonly userId: string };
  readonly limiter?: GatewayExecutionLimiter;
  /** What a published dataset says about its fields, for the chart hint's labels and formats. */
  readonly shapeOf?: (dataset: string) => DatasetShape | undefined;
  /**
   * What the published release says about a dataset that shapes a query: its
   * time dimension (the field a grain buckets) and the row limit a query
   * without one gets.
   */
  readonly datasetFacts?: (dataset: string) => McpDatasetFacts | undefined;
  /**
   * An end user's permission set and constraints. Both cross to
   * the executor in the envelope, whose data plane refuses hidden datasets,
   * fields and joins like unknown ones and ANDs the constraints onto every
   * query (RFC 0019), exactly as REST sends them.
   */
  readonly endUser?: {
    readonly datasets: readonly AnyDataset[];
    readonly permission: EmbedPermissionSetDatasets;
    readonly constraints: readonly EmbedConstraint[];
  };
  /**
   * Starts a request-history record. Called for `query_dataset` and, so a
   * tenant's whole session shows in history, for `list_datasets` and
   * `get_dataset_schema`; only a query can ever be billed.
   */
  readonly createInvocation?: (input: {
    readonly requestId: string;
    readonly traceId: string;
    readonly datasetName: string | null;
    /** A tool call; `access` refusals are recorded before any tool runs. */
    readonly operation: McpToolOperation;
  }) => InvocationRecord;
}

/**
 * Core's data plane refuses a query its dataset can't answer with one generic
 * sentence and code, and keeps the reason (decision 0003). Until it names the
 * field, the agent gets the checks that cover what it refuses.
 */
const SEMANTIC_INPUT_INVALID_MESSAGE =
  "The dataset can't answer this query as written. Check that every dimension, measure, " +
  "filter field and segment is one get_dataset_schema lists for this dataset, that each " +
  "filter uses an operator its entry in filters lists (null checks only where listed), and " +
  "that orderBy names a dimension or measure the query selects, or period. A window or " +
  "shift measure also needs a grain and a bounded range on the time dimension.";

/** A published dataset's facts that shape a `query_dataset` call. */
export interface McpDatasetFacts {
  readonly timeKey?: string;
  /** Core's MCP default: 100 rows, or the dataset's lower `maxResultSize`. */
  readonly defaultLimit: number;
}

/** Add hosted query execution to an immutable discovery executor. */
export function createRemoteMcpExecutor(
  discovery: MCPToolExecutor,
  context: RemoteMcpContext,
  dependencies: ExecutorClientDependencies = {},
): MCPToolExecutor {
  return {
    ...discovery,
    listTools: () => discovery.listTools(),
    listPrompts: () => discovery.listPrompts(),
    getPrompt: (name, args) => discovery.getPrompt(name, args),
    getManifestHash: () => discovery.getManifestHash(),
    async callTool(name, args, signal) {
      const discoveryOperation = Object.hasOwn(DISCOVERY_OPERATIONS, name)
        ? DISCOVERY_OPERATIONS[name]
        : undefined;
      if (name !== "query_dataset" && !discoveryOperation) {
        return discovery.callTool(name, args, signal);
      }
      const input = (args ?? {}) as Record<string, unknown>;
      const requestId = randomUUID();
      const trace = startGatewayTrace({
        transport: "mcp",
        requestId,
        projectId: context.projectId,
        draft: Boolean(context.draftId),
        incomingTraceparent: context.incomingTraceparent ?? null,
      });
      const result = await trace.run(() =>
        discoveryOperation
          ? discover(name, discoveryOperation, input, requestId, trace, signal)
          : queryDataset(input, requestId, trace, signal),
      );
      return withRequestId(result, requestId);
    },
  };

  /** Answers a discovery tool and logs it; never limited, executed or billed. */
  async function discover(
    name: string,
    operation: McpToolOperation,
    input: Record<string, unknown>,
    requestId: string,
    trace: GatewayTrace,
    signal: AbortSignal | undefined,
  ): Promise<ToolResult> {
    const datasetName =
      operation === "dataset-schema" && typeof input.dataset === "string" ? input.dataset : null;
    const invocation = context.createInvocation?.({
      requestId,
      traceId: trace.traceId,
      datasetName,
      operation,
    });
    let result: ToolResult;
    try {
      result = await discovery.callTool(name, input, signal);
    } catch (error) {
      await invocation?.finish(new Response(null, { status: 500 }), {
        outcomeCategory: "unexpected-internal-failure",
      });
      throw error;
    }
    if (result.isError) {
      const failure = discoveryFailure(result);
      await invocation?.finish(Response.json(result, { status: failure.status }), {
        outcomeCategory: failure.outcomeCategory,
        failureCode: failure.failureCode,
      });
    } else {
      await invocation?.finish(Response.json(result), { outcomeCategory: "success" });
    }
    return result;
  }

  async function queryDataset(
    input: Record<string, unknown>,
    requestId: string,
    trace: GatewayTrace,
    signal: AbortSignal | undefined,
  ): Promise<ToolResult> {
    const datasetName = typeof input.dataset === "string" ? input.dataset : null;
    const invocation = context.createInvocation?.({
      requestId,
      traceId: trace.traceId,
      datasetName,
      operation: "dataset-query",
    });
    // Every record started here is finished, however the call ends.
    return finishOnThrow(invocation, () =>
      admitAndQuery(input, requestId, trace, invocation, signal ?? context.signal),
    );
  }

  async function admitAndQuery(
    input: Record<string, unknown>,
    requestId: string,
    trace: GatewayTrace,
    invocation: InvocationRecord | undefined,
    signal: AbortSignal | undefined,
  ): Promise<ToolResult> {
    // Admitted and settled as on REST (`admitAndSettle`), with the signed-in user's own
    // allowance too; a caller that went away stops waiting for a slot.
    return admitAndSettle<ToolResult>({
      limiter: context.limiter ?? datasetExecutionLimiter,
      scope: {
        projectId: context.projectId,
        identity: context.limiterIdentity,
        ...(context.fallbackLimiterIdentity
          ? { fallbackIdentity: context.fallbackLimiterIdentity }
          : {}),
        ...(context.user === undefined ? {} : { user: context.user }),
        ...(context.tenantId === undefined ? {} : { tenantKey: context.tenantId }),
      },
      ...(signal ? { signal } : {}),
      invocation,
      refused: async (permit) => {
        // The plan's allowance, or a paid plan's monthly cap past its
        // soft allowance: REST's 402, as a tool error no retry fixes.
        if (permit.plan) {
          const result = errorResult({
            category: "plan-exhausted",
            code: permit.plan.code,
            // An end user isn't told about the provider's plan (END_USER_PLAN_LIMIT_MESSAGE).
            message: context.endUser ? END_USER_PLAN_LIMIT_MESSAGE : permit.plan.message,
            retryable: false,
            relist: false,
          });
          await invocation?.finish(Response.json(result, { status: PLAN_LIMIT_STATUS }), {
            outcomeCategory: "gateway-capacity",
            failureCode: permit.plan.code,
          });
          return result;
        }
        // The same refusal REST answers with a 429, as a retryable tool error
        // an agent can act on rather than a transport failure.
        const failure = rateLimitFailure(permit.refusedBy);
        const result = errorResult({
          category: "rate-limited",
          ...failure,
          retryable: true,
          relist: false,
          retryAfterSeconds: permit.retryAfterSeconds,
        });
        await invocation?.finish(Response.json(result, { status: 429 }), {
          outcomeCategory: "gateway-capacity",
          failureCode: failure.code,
        });
        return result;
      },
      run: (finish) => execute(input, requestId, trace, finish, signal),
      meteringUnavailable: (error) =>
        errorResult({
          category: "executor-unavailable",
          code: error.code,
          message: METERING_UNAVAILABLE_MESSAGE,
          retryable: true,
          relist: false,
          retryAfterSeconds: 1,
        }),
    });
  }

  /** Whether this query reads every customer (decision 0022): only a member's, never a customer's. */
  function allCustomers(dataset: unknown) {
    return (
      typeof dataset === "string" &&
      context.tenantId === undefined &&
      context.endUser === undefined &&
      context.allCustomersDatasets?.has(dataset) === true
    );
  }

  async function execute(
    input: Record<string, unknown>,
    requestId: string,
    trace: GatewayTrace,
    finish: FinishInvocation,
    signal: AbortSignal | undefined,
  ): Promise<ToolResult> {
    // As on REST: a field `query_dataset` neither advertises nor maps
    // below (the served-capabilities table's unmapped MCP fields), or any
    // argument it doesn't know, is refused by name, never dropped, since
    // dropping it would answer a different question.
    const refused = refusedQueryFields(input, "mcp");
    if (refused.length > 0) {
      const failure = {
        category: "input-invalid",
        code: "HQ_CLOUD_SEMANTIC_FIELD_UNSUPPORTED",
        message: `${refused.map((field) => `\`${field}\``).join(", ")} ${
          refused.length === 1 ? "isn't" : "aren't"
        } supported in dataset queries yet. Remove ${
          refused.length === 1 ? "it" : "them"
        } and query again.`,
        retryable: false,
        relist: false,
      } as const;
      const result = errorResult(failure);
      await finish(Response.json(result, { status: 400 }), {
        outcomeCategory: failure.category,
        failureCode: failure.code,
      });
      return result;
    }
    const facts =
      typeof input.dataset === "string" ? context.datasetFacts?.(input.dataset) : undefined;
    const order = checkOrderBy(input, facts?.timeKey);
    if (!order.ok) {
      const failure = {
        category: "input-invalid",
        code: "HQ_CLOUD_ORDER_BY_UNSELECTED",
        message: order.message,
        retryable: false,
        relist: false,
      } as const;
      const result = errorResult(failure);
      await finish(Response.json(result, { status: 400 }), {
        outcomeCategory: failure.category,
        failureCode: failure.code,
      });
      return result;
    }
    const operation = {
      kind: "dataset",
      dataset: input.dataset,
      ...(input.dimensions === undefined ? {} : { dimensions: input.dimensions }),
      ...(input.measures === undefined ? {} : { measures: input.measures }),
      // `query_dataset` advertises Core's flat `{ field, operator, value }`
      // filters; the semantic operation carries protocol comparisons.
      ...(input.filters === undefined ? {} : { filters: protocolFilters(input.filters) }),
      ...(input.having === undefined ? {} : { having: input.having }),
      ...(order.orderBy === undefined ? {} : { orderBy: order.orderBy }),
      // The description promises Core's default when no limit is given; the
      // data plane's own default is its maximum.
      ...(input.limit === undefined
        ? { limit: facts?.defaultLimit ?? DEFAULT_QUERY_LIMIT }
        : { limit: input.limit }),
      ...(input.offset === undefined ? {} : { offset: input.offset }),
      ...(input.grain === undefined ? {} : { by: input.grain }),
      ...(input.timezone === undefined ? {} : { timezone: input.timezone }),
      // Advertised only for a dataset that declares segments (RFC 0015).
      ...(input.segments === undefined ? {} : { segments: input.segments }),
      includeMeta: true,
    };
    let request;
    try {
      request = semanticEnvelope({
        requestId,
        projectId: context.projectId,
        activationRevision: context.activationRevision,
        principal: context.principal,
        tenantId: context.tenantId,
        allCustomers: allCustomers(input.dataset),
        datasetAccess: context.datasetAccess,
        // An end user's visibility record for the queried dataset, trimmed as REST trims it.
        ...(context.endUser
          ? {
              fieldVisibility: endUserFieldVisibility(
                context.endUser.datasets,
                context.endUser.permission,
                input.dataset,
              ),
              constraints: context.endUser.constraints,
            }
          : {}),
        draftId: context.draftId,
        operation,
      });
    } catch {
      const failure = {
        category: "input-invalid",
        code: "HQ_SEMANTIC_INPUT_INVALID",
        message: describeInvalidOperation(operation) ?? "The semantic query input is invalid.",
        retryable: false,
        relist: false,
      } as const;
      const result = errorResult(failure);
      await finish(Response.json(result, { status: 400 }), {
        outcomeCategory: failure.category,
        failureCode: failure.code,
      });
      return result;
    }
    if (request.customers === "all" && context.user)
      void recordAllCustomersRead(context.projectId, context.user.userId);
    let result;
    try {
      // An identical execution already running is joined, not run again (0016).
      ({ result } = await invokeExecutionServiceShared(
        { request, traceparent: trace.traceparent, signal },
        dependencies,
      ));
    } catch (error) {
      const configuration = error instanceof ExecutorNotConfiguredError;
      const category = configuration ? "configuration-invalid" : "executor-failed";
      const failure = {
        category,
        code: configuration ? "HQ_CLOUD_EXECUTOR_NOT_CONFIGURED" : "HQ_CLOUD_EXECUTOR_FAILED",
        message: PROTOCOL_SEMANTIC_FAILURE_MESSAGES[category],
        retryable: !configuration,
        relist: false,
      } as const;
      const toolResult = errorResult(failure);
      await finish(Response.json(toolResult, { status: semanticFailureHttpStatus(failure) }), {
        outcomeCategory: category,
        failureCode: failure.code,
        requestBody: request.operation,
      });
      return toolResult;
    }

    if (!result.ok) {
      const toolResult = errorResult(
        result.failure.category === "tenant-required"
          ? { ...result.failure, message: tenantRequiredMessage(context.tenantRemedy) }
          : result.failure.code === "HQ_SEMANTIC_INPUT_INVALID"
            ? { ...result.failure, message: SEMANTIC_INPUT_INVALID_MESSAGE }
            : // One closed to the member mustn't read differently for having no endpoint.
              context.datasetAccess.visibility &&
                result.failure.code === "HQ_SEMANTIC_NOT_PUBLISHED"
              ? {
                  ...result.failure,
                  code: "HQ_SEMANTIC_DATASET_NOT_FOUND",
                  path: "$.operation.dataset",
                }
              : result.failure,
      );
      await finish(
        Response.json(toolResult, {
          status: semanticFailureHttpStatus(result.failure),
        }),
        {
          outcomeCategory: result.failure.category,
          failureCode: result.failure.code,
          requestBody: request.operation,
        },
      );
      return toolResult;
    }
    // Core's MCP result contract (`buildMCPQueryResult`): the data plane reports
    // no cache outcome, which Core states as `bypass`.
    const value = {
      data: result.result.data,
      meta: {
        rowCount: result.result.meta.rowCount,
        ...(result.result.meta.pagination ? { pagination: result.result.meta.pagination } : {}),
        cache: { status: "bypass" as const },
      },
    };
    const toolResult = {
      content: [{ type: "text" as const, text: JSON.stringify(value) }],
      structuredContent: value,
    };
    const chart = {
      [MCP_CHART_META_KEY]: chartHint(
        input,
        typeof input.dataset === "string" ? context.shapeOf?.(input.dataset) : undefined,
      ),
    };
    const usage = await finish(Response.json(toolResult), {
      outcomeCategory: "success",
      responseRows: result.result.meta.rowCount,
      requestBody: request.operation,
    });
    // Past a paid plan's allowance the query is still served, metered as
    // overage, and its caller warned. The organisation's usage is for
    // its own members and keys: `finish` reports none for an end user acting
    // under one of its keys or a tenant grant, and this checks again.
    if (usage && !context.endUser) {
      return { ...toolResult, _meta: { ...chart, ...planUsageMeta(usage) } };
    }
    return { ...toolResult, _meta: chart };
  }
}
