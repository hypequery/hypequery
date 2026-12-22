import type { BetaMessageParam } from "@anthropic-ai/sdk/resources/beta/messages/messages";
import type { QueryFailure } from "@hypequery/embed/internal/protocol";

/**
 * Where a stored `run_query` tool result keeps the gateway request its rows
 * came from, so an answer reloaded from a thread still names
 * it. The app's own key on the stored block: the model never sees it, because
 * `modelHistory` takes it off before a thread's turns are sent again.
 */
const REQUEST_ID_KEY = "hypequery_request_id";
/** Likewise, why a failed query failed, so its step reloads with it. */
const FAILURE_KEY = "hypequery_query_failure";
const CLOUD_KEYS = [REQUEST_ID_KEY, FAILURE_KEY] as const;

type Content = BetaMessageParam["content"];

/**
 * A turn's content with each answered tool result marked with its request ID,
 * and each failed query's result with why it failed.
 */
export function withRequestIds(
  content: Content,
  requestIds: ReadonlyMap<string, string>,
  failures: ReadonlyMap<string, QueryFailure> = new Map(),
): Content {
  if (!content || typeof content === "string" || (requestIds.size === 0 && failures.size === 0))
    return content;
  return content.map((block) => {
    if (block.type !== "tool_result") return block;
    const requestId = requestIds.get(block.tool_use_id);
    const failure = failures.get(block.tool_use_id);
    if (!requestId && !failure) return block;
    return {
      ...block,
      ...(requestId ? { [REQUEST_ID_KEY]: requestId } : {}),
      ...(failure ? { [FAILURE_KEY]: failure } : {}),
    };
  });
}

/** The request ID stored on a tool result block, if any. */
export function storedRequestId(block: object): string | undefined {
  const value = (block as Record<string, unknown>)[REQUEST_ID_KEY];
  return typeof value === "string" ? value : undefined;
}

/** Why a stored failed query failed, if it was kept: only its string fields. */
export function storedFailure(block: object): QueryFailure | undefined {
  const value = (block as Record<string, unknown>)[FAILURE_KEY];
  if (!value || typeof value !== "object") return undefined;
  const { category, code, requestId } = value as Record<string, unknown>;
  const failure: QueryFailure = {
    ...(typeof category === "string" ? { category } : {}),
    ...(typeof code === "string" ? { code } : {}),
    ...(typeof requestId === "string" ? { requestId } : {}),
  };
  return Object.keys(failure).length ? failure : undefined;
}

/** A stored message exactly as the Messages API accepts it: the app's keys removed. */
export function modelHistory(message: {
  readonly role: string;
  readonly content: Content;
}): BetaMessageParam {
  const content =
    !message.content || typeof message.content === "string"
      ? message.content
      : message.content.map((block) => {
          if (block.type !== "tool_result" || !CLOUD_KEYS.some((key) => key in block)) return block;
          const rest: Record<string, unknown> = { ...block };
          for (const key of CLOUD_KEYS) delete rest[key];
          return rest as unknown as typeof block;
        });
  return { role: message.role, content } as BetaMessageParam;
}
