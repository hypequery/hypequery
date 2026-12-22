import { createHash, randomUUID } from "node:crypto";
import type { MCPToolExecutor } from "@hypequery/mcp";
import { z } from "zod";

import type { McpPrincipalContext } from "@/lib/mcp/authorization";
import { toolPresentation } from "@/lib/mcp/tool-annotations";
import { hostedToolError } from "@/lib/mcp/tool-errors";
import {
  FEEDBACK_TOOL_DESCRIPTION,
  FEEDBACK_TOOL_NAME,
  FEEDBACK_TOOL_TITLE,
  feedbackReportInput,
  type FeedbackReceipt,
} from "../agent-feedback/input";
import {
  recordAgentFeedback,
  type FeedbackReporter,
  type FeedbackSurface,
  type RecordFeedbackResult,
} from "../agent-feedback/store";

type Tool = Awaited<ReturnType<MCPToolExecutor["listTools"]>>["tools"][number];
type CallResult = Awaited<ReturnType<MCPToolExecutor["callTool"]>>;

/** `hypequery_feedback` as MCP lists it, from the same schema as `feedback.create`. */
export function feedbackTool(): Tool {
  const schema = z.toJSONSchema(feedbackReportInput, { io: "input" }) as Record<string, unknown>;
  delete schema.$schema;
  return {
    name: FEEDBACK_TOOL_NAME,
    description: FEEDBACK_TOOL_DESCRIPTION,
    inputSchema: { ...schema, type: "object" } as Tool["inputSchema"],
    // It sends a report to hypequery, so Claude asks first, though it changes
    // nothing of the caller's.
    ...toolPresentation(FEEDBACK_TOOL_TITLE, { readOnly: false, idempotent: false }),
  };
}

/**
 * Who a project endpoint's caller is, as a feedback reporter. The project and
 * tenant are the authorized principal's; nothing comes from the arguments.
 */
export function feedbackReporterFor(principal: McpPrincipalContext): FeedbackReporter {
  if (principal.endUser) {
    return {
      kind: "customer",
      projectId: principal.projectId,
      tenantKey: principal.tenantId ?? null,
      subject: principal.endUser.subject,
    };
  }
  if (principal.actor.kind === "session") {
    return { kind: "member", userId: principal.actor.userId, projectId: principal.projectId };
  }
  return {
    kind: "credential",
    credentialId: principal.actor.credentialId,
    projectId: principal.projectId,
    tenantKey: principal.tenantId ?? null,
  };
}

function receipt(result: FeedbackReceipt): CallResult {
  return {
    content: [{ type: "text", text: JSON.stringify(result) }],
    structuredContent: result,
  };
}

export interface FeedbackToolOptions {
  readonly principal: McpPrincipalContext;
  readonly surface: Extract<FeedbackSurface, "project_mcp" | "draft_mcp" | "connector">;
  readonly request: Request;
  /** Injected in tests; the real one writes `agent_feedback`. */
  readonly record?: (
    input: Parameters<typeof recordAgentFeedback>[0],
  ) => Promise<RecordFeedbackResult>;
}

/**
 * Adds `hypequery_feedback` to a project MCP endpoint's data tools.
 * Every caller that may reach the endpoint may report, customers included
 * (decision 0019 §13); the report is bound to the caller's project and tenant.
 */
export function withFeedbackTool(
  executor: MCPToolExecutor,
  options: FeedbackToolOptions,
): MCPToolExecutor {
  const tool = feedbackTool();
  const record = options.record ?? ((input) => recordAgentFeedback(input));

  async function report(args: Record<string, unknown>): Promise<CallResult> {
    const parsed = feedbackReportInput.safeParse(args);
    if (!parsed.success) {
      const issues = parsed.error.issues
        .map((issue) => `${issue.path.join(".") || "(root)"}: ${issue.message}`)
        .join("; ");
      return hostedToolError({
        category: "input-invalid",
        code: "HQ_CLOUD_FEEDBACK_INVALID",
        message: `The report is invalid: ${issues}. Pass only the fields hypequery_feedback lists.`,
        retryable: false,
        relist: false,
      });
    }
    const outcome = await record({
      reporter: feedbackReporterFor(options.principal),
      surface: options.surface,
      report: parsed.data,
      requestId: `req_${randomUUID().replaceAll("-", "")}`,
      userAgent: options.request.headers.get("user-agent"),
    });
    if (outcome.ok) return receipt({ id: outcome.id, received: true });
    if (outcome.reason === "rate-limited") {
      return hostedToolError({
        category: "rate-limited",
        code: "HQ_CLOUD_FEEDBACK_RATE_LIMITED",
        message:
          "Too many feedback reports from this connection; carry on with the task and report later.",
        retryable: true,
        relist: false,
        retryAfterSeconds: outcome.retryAfterSeconds,
      });
    }
    return hostedToolError({
      category: "not-found",
      code: "HQ_CLOUD_FEEDBACK_PROJECT_GONE",
      message: "This project no longer exists, so the report could not be filed.",
      retryable: false,
      relist: false,
    });
  }

  return {
    async listTools(signal) {
      const listed = await executor.listTools(signal);
      return { ...listed, tools: [...listed.tools, tool] };
    },
    async callTool(name, args, signal) {
      if (name === FEEDBACK_TOOL_NAME) {
        try {
          return await report(args ?? {});
        } catch (error) {
          console.error("Agent feedback could not be recorded.", {
            code: "HQ_CLOUD_FEEDBACK_FAILED",
            ...(error instanceof Error ? { name: error.name, message: error.message } : {}),
          });
          return hostedToolError({
            category: "executor-unavailable",
            code: "HQ_CLOUD_FEEDBACK_FAILED",
            message: "The report could not be recorded; carry on with the task.",
            retryable: true,
            relist: false,
          });
        }
      }
      return executor.callTool(name, args, signal);
    },
    listPrompts: (signal) => executor.listPrompts(signal),
    getPrompt: (name, args, signal) => executor.getPrompt(name, args, signal),
    getManifestHash: () =>
      createHash("sha256").update(`feedback:v1:${executor.getManifestHash()}`).digest("hex"),
  };
}
