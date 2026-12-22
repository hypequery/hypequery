import type { MCPToolExecutor } from "@hypequery/mcp";
import type { ProtocolDeploymentReleaseTarget } from "@hypequery/protocol";
import { EMBED_USAGE_LIMIT_CODE } from "@hypequery/embed/internal/protocol";
import { z } from "zod";

import type { ActiveDeploymentContract } from "@/lib/control-plane/active-contract";
import {
  askEmbeddedAssistant,
  type AskAnswer,
  type AskDependencies,
  type AskOutcome,
} from "@/lib/embed-chat/ask";
import {
  EMBED_CHAT_UNAVAILABLE,
  EMBED_USAGE_LIMIT_MESSAGES,
  retryAfterSeconds,
} from "@/lib/embed-chat/limits";
import { forModel } from "@/lib/chat/model-text";
import { redactedText } from "@/lib/privacy/redact-secrets";
import { MCP_ASK_TIMEOUT_MS } from "@/lib/mcp-catalog/request-budget";
import type { JSONRPCMessage } from "@modelcontextprotocol/sdk/types.js";
import type { McpPrincipalContext } from "./authorization";
import { toolPresentation } from "./tool-annotations";
import { hostedToolError } from "./tool-errors";

type Tool = Awaited<ReturnType<MCPToolExecutor["listTools"]>>["tools"][number];
type CallResult = Awaited<ReturnType<MCPToolExecutor["callTool"]>>;

export const ASK_TOOL_NAME = "ask";

/**
 * How long the assistant's turn may run: it ends itself, and says so, before
 * the exchange's own deadline (`MCP_ASK_TIMEOUT_MS`) cuts it off.
 */
export const ASK_TURN_DEADLINE_MS = MCP_ASK_TIMEOUT_MS - 10_000;

/** Whether an MCP message calls `ask`, so its exchange gets the longer deadline. */
export function isAskCall(message: JSONRPCMessage) {
  return (
    "method" in message &&
    message.method === "tools/call" &&
    (message.params as { name?: unknown } | undefined)?.name === ASK_TOOL_NAME
  );
}

/** Rows per answer, as many as a stored chat turn keeps per query. */
export const ASK_MAX_ROWS_PER_ANSWER = 50;
/** The whole result as text: rows are halved until it fits. */
export const ASK_MAX_RESULT_BYTES = 32 * 1024;

const askInput = z
  .object({
    // As long as a message in the embed's chat; pasted credentials are redacted.
    question: z
      .string()
      .trim()
      .min(1)
      .max(4_000)
      .refine((value) => !value.includes("\u0000"))
      .transform(redactedText),
  })
  .strict();

/** `ask` as MCP lists it. */
export function askTool(): Tool {
  return {
    name: ASK_TOOL_NAME,
    description:
      "Ask the data assistant one question about your organisation's data, in plain language. " +
      "It chooses the datasets and runs the queries itself, and returns its answer text, the " +
      `rows behind each answer (up to ${ASK_MAX_ROWS_PER_ANSWER} per answer) and the chart it ` +
      "would draw for each. A `notice` says the reply stopped before it was finished. Each call is one assistant message against your daily limit and " +
      "starts a new conversation, so include everything the question needs. To run exact " +
      "queries yourself, use list_datasets, get_dataset_schema and query_dataset.",
    inputSchema: {
      type: "object",
      properties: {
        question: { type: "string", minLength: 1, maxLength: 4_000 },
      },
      required: ["question"],
      additionalProperties: false,
    },
    // It reads data and changes nothing, though each call spends a message.
    ...toolPresentation("Ask the data assistant", { readOnly: true, idempotent: false }),
  };
}

type ShownAnswer = Omit<AskAnswer, "rows"> & {
  readonly rows: readonly Record<string, unknown>[];
  /** Set when `rows` holds only the first rows of the answer. */
  readonly showingFirst?: number;
};

/** The reply, with each answer's rows halved until the whole fits. */
export function askResult(text: string, answers: readonly AskAnswer[], notice?: string) {
  let shown = ASK_MAX_ROWS_PER_ANSWER;
  for (;;) {
    const value: { text: string; notice?: string; answers: ShownAnswer[] } = {
      text,
      ...(notice ? { notice } : {}),
      answers: answers.map((answer) => ({
        ...answer,
        rows: answer.rows.slice(0, shown),
        ...(answer.rows.length > shown ? { showingFirst: shown } : {}),
      })),
    };
    const serialized = forModel(JSON.stringify(value));
    if (Buffer.byteLength(serialized) <= ASK_MAX_RESULT_BYTES || shown === 0)
      return { content: [{ type: "text" as const, text: serialized }], structuredContent: value };
    shown = Math.floor(shown / 2);
  }
}

function refusal(outcome: Exclude<AskOutcome, { ok: true }>, now: Date): CallResult {
  switch (outcome.refusal) {
    // The embed's own refusal: one code, the limit named in the message.
    case "usage-limit":
      return hostedToolError({
        category: "rate-limited",
        code: EMBED_USAGE_LIMIT_CODE,
        message: EMBED_USAGE_LIMIT_MESSAGES[outcome.limit],
        retryable: false,
        relist: false,
        retryAfterSeconds: retryAfterSeconds(outcome.limit, now),
      });
    case "unavailable":
      return hostedToolError({
        category: "executor-unavailable",
        code: EMBED_CHAT_UNAVAILABLE.code,
        message: outcome.message,
        retryable: false,
        relist: false,
      });
    case "forbidden":
      return hostedToolError({
        category: "forbidden",
        code: "HQ_CLOUD_ACCESS_PERMISSION_SET_MISSING",
        message: outcome.message,
        retryable: false,
        relist: false,
      });
    case "not-found":
      return hostedToolError({
        category: "not-found",
        code: "HQ_CLOUD_GATEWAY_NOT_FOUND",
        message: outcome.message,
        retryable: false,
        relist: false,
      });
    case "failed":
      return hostedToolError({
        category: "executor-failed",
        code: "HQ_CLOUD_ASK_FAILED",
        message: outcome.message,
        retryable: true,
        relist: false,
      });
  }
}

export interface AskToolOptions {
  readonly principal: McpPrincipalContext;
  readonly snapshot: ActiveDeploymentContract;
  readonly target: ProtocolDeploymentReleaseTarget;
  readonly request: Request;
  /** Injected in tests. */
  readonly dependencies?: AskDependencies;
  readonly now?: () => Date;
}

/**
 * Adds `ask` to a tenant's MCP tools: one question to the managed
 * embedded assistant, as the end user the connection belongs to. Only an end
 * user's connection gets it (a minted or customer-issued token, or a tenant
 * sign-in): their permission set, constraints and message limits are the
 * assistant's, exactly as in the embed.
 */
export function withAskTool(executor: MCPToolExecutor, options: AskToolOptions): MCPToolExecutor {
  const { principal } = options;
  const endUser = principal.endUser;
  if (!endUser || principal.actor.kind !== "credential" || principal.tenantId === undefined)
    return executor;
  const identity = {
    projectId: principal.projectId,
    credentialId: principal.actor.credentialId,
    tenantKey: principal.tenantId,
    subject: endUser.subject,
    // As every hosted query names it (`createTargetDataExecutor`).
    principal: {
      subject: principal.principal.subject ?? principal.actor.credentialId,
      roles: principal.principal.roles ?? [],
      scopes: principal.principal.scopes ?? [],
    },
    permissionSetId: endUser.permissionSetId,
    permission: endUser.permission,
    constraints: endUser.constraints,
  };
  const tool = askTool();
  const now = options.now ?? (() => new Date());

  async function ask(args: unknown, signal: AbortSignal | undefined): Promise<CallResult> {
    const parsed = askInput.safeParse(args ?? {});
    if (!parsed.success)
      return hostedToolError({
        category: "input-invalid",
        code: "HQ_CLOUD_ASK_INVALID",
        message: "Pass one question as `question`, up to 4,000 characters.",
        retryable: false,
        relist: false,
      });
    const outcome = await askEmbeddedAssistant(
      {
        endUser: identity,
        snapshot: options.snapshot,
        question: parsed.data.question,
        request: options.request,
        target: options.target,
        signal: AbortSignal.any([
          AbortSignal.timeout(ASK_TURN_DEADLINE_MS),
          ...(signal ? [signal] : []),
        ]),
      },
      options.dependencies,
    );
    return outcome.ok
      ? askResult(outcome.text, outcome.answers, outcome.notice)
      : refusal(outcome, now());
  }

  return {
    ...executor,
    async listTools(signal) {
      const listed = await executor.listTools(signal);
      return { ...listed, tools: [...listed.tools, tool] };
    },
    async callTool(name, args, signal) {
      if (name !== ASK_TOOL_NAME) return executor.callTool(name, args, signal);
      try {
        return await ask(args, signal);
      } catch (error) {
        console.error("The ask tool failed.", {
          code: "HQ_CLOUD_ASK_FAILED",
          ...(error instanceof Error ? { name: error.name } : {}),
        });
        return hostedToolError({
          category: "executor-failed",
          code: "HQ_CLOUD_ASK_FAILED",
          message: "The assistant could not respond. Try again.",
          retryable: true,
          relist: false,
        });
      }
    },
  };
}
