import { failureText } from "@/lib/execution/failure-text";
import {
  MCPToolError,
  classifyMCPToolError,
  formatMCPToolError,
  type MCPToolErrorCategory,
  type MCPToolErrorCode,
  type MCPToolExecutor,
} from "@hypequery/mcp";

type ToolResult = Awaited<ReturnType<MCPToolExecutor["callTool"]>>;

/**
 * A hosted `query_dataset` failure: a data-plane failure (`category` is the
 * protocol's), or one the gateway raised before execution. The gateway's own
 * `code` stays in the request log; agents see Core's vocabulary.
 */
export interface HostedToolFailure {
  readonly category: string;
  readonly code: string;
  readonly message: string;
  readonly retryable: boolean;
  /** The caller must re-read discovery before retrying. */
  readonly relist: boolean;
  readonly retryAfterSeconds?: number;
}

/**
 * Core's MCP error code and category for a hosted failure.
 *
 * Core's MCP error envelope is closed: an SDK client checks every error
 * result against it and refuses anything else, so a hosted failure has to be
 * stated in Core's terms (`MCP_*` codes, five categories) to reach the agent
 * at all. What Core has no word for goes in the message, and the gateway's own
 * code goes in `reason`.
 */
function coreError(failure: HostedToolFailure): {
  code: MCPToolErrorCode;
  category?: MCPToolErrorCategory;
} {
  switch (failure.category) {
    case "input-invalid":
      return { code: "MCP_INVALID_ARGUMENTS" };
    case "not-found":
      return { code: "MCP_NOT_FOUND" };
    case "unauthenticated":
    case "forbidden":
    case "tenant-required":
      return { code: "MCP_UNAUTHORIZED" };
    case "stale-activation":
      return { code: "MCP_STALE_CONTRACT" };
    case "cancelled":
      // The data plane cancels a query that runs past its deadline.
      return { code: "MCP_QUERY_TIMEOUT" };
    case "budget-exceeded":
      return { code: "MCP_RESULT_TOO_LARGE" };
    case "rate-limited":
      return { code: "MCP_RATE_LIMITED", category: "budget" };
    // The organisation's plan: a budget, but not one waiting resets.
    // `reason` carries `HQ_CLOUD_PLAN_EXECUTIONS_EXHAUSTED`.
    case "plan-exhausted":
      return { code: "MCP_RATE_LIMITED", category: "budget" };
    default:
      // configuration-invalid, unsupported-capability, executor-unavailable,
      // executor-failed, output-invalid, and anything newer.
      return { code: "MCP_EXECUTION_FAILED" };
  }
}

function retryHint(failure: HostedToolFailure): string {
  const hints = [
    ...(failure.retryAfterSeconds === undefined
      ? []
      : [
          `Retry after ${failure.retryAfterSeconds} second${failure.retryAfterSeconds === 1 ? "" : "s"}.`,
        ]),
    ...(failure.relist && failure.category !== "stale-activation"
      ? ["Call list_datasets and get_dataset_schema again before retrying."]
      : []),
  ];
  return hints.length === 0 ? "" : ` ${hints.join(" ")}`;
}

/** A hosted failure as the tool error Core's own MCP servers return. */
export function hostedToolError(failure: HostedToolFailure): ToolResult {
  const { code, category } = coreError(failure);
  // The wait and the relist go in the envelope's own fields (read by
  // `@hypequery/agent` and Python `hypequery.agent`) and stay in the message
  // for clients that only show text. `reason` is the gateway's stable code.
  const error = new MCPToolError(code, `${failureText(failure)}${retryHint(failure)}`, {
    ...(category === undefined ? {} : { category }),
    retryable: failure.retryable,
    correctable: failure.category === "input-invalid" || failure.category === "not-found",
    ...(failure.retryAfterSeconds === undefined
      ? {}
      : { retryAfterSeconds: failure.retryAfterSeconds }),
    ...(failure.relist ? { relist: true } : {}),
    reason: failure.code,
  });
  return {
    isError: true,
    content: [{ type: "text", text: formatMCPToolError(error) }],
    structuredContent: { error: classifyMCPToolError(error) },
  };
}
