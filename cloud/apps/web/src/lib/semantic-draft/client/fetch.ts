import { RequestError } from "@/lib/client/fetch";
import { describeIssuePath } from "@/lib/semantic-draft/checks/issue-path";
import type { GateIssue, GateResult } from "@/lib/semantic-draft/checks/gate-types";

/**
 * The headers for a request about one draft: `x-hypequery-draft-id` when
 * there is a draft (none means Published), and a JSON content type when the
 * request sends a JSON body.
 */
export function draftHeaders(
  draftId: string | null | undefined,
  json = false,
): Record<string, string> {
  return {
    ...(json ? { "content-type": "application/json" } : {}),
    ...(draftId ? { "x-hypequery-draft-id": draftId } : {}),
  };
}

/**
 * `fetch` for a request about one draft: adds `draftHeaders`, and sends
 * `json` (when given) as the JSON body. Headers passed in `init` are added
 * after the draft's.
 */
export function draftFetch(
  draftId: string | null | undefined,
  path: string,
  {
    json,
    headers,
    ...init
  }: Omit<RequestInit, "headers" | "body"> & {
    json?: unknown;
    headers?: Record<string, string>;
  } = {},
) {
  const sendsJson = json !== undefined;
  return fetch(path, {
    ...init,
    headers: { ...draftHeaders(draftId, sendsJson), ...headers },
    ...(sendsJson ? { body: JSON.stringify(json) } : {}),
  });
}

const gateLabels: Record<string, string> = {
  protocol: "Data model validation",
  schema: "Table and column validation",
  copy: "Labels and descriptions",
  execution: "ClickHouse test queries",
  discovery: "Dataset discovery",
};
const skippedMessages = new Set(["Fix the earlier checks first.", "Fix the contract first."]);
const actionableMessages: Record<string, string> = {
  "Could not reach ClickHouse.":
    "Could not reach ClickHouse. Check the connection in Settings and try again.",
  "Connect ClickHouse first.": "Connect ClickHouse in Settings, then try again.",
  "MCP clients could not list this data model.":
    "Dataset discovery failed. Try again. If it keeps failing, contact support.",
};

/** Keep the actual validation cause and its model location, without skipped follow-on checks. */
export async function errorOf(response: Response, fallback: string, contract?: unknown) {
  let body: {
    error?: string;
    gates?: GateResult[];
    issues?: GateIssue[];
    update?: { gates?: GateResult[]; contract?: unknown };
  } = {};
  try {
    body = await response.json();
  } catch {
    /* Proxies can return HTML or an empty body. */
  }
  if (response.status === 401) return "Your session has expired. Sign in again to continue.";
  const gates = body?.gates ?? body?.update?.gates;
  const failures = Array.isArray(gates)
    ? gates.filter((gate) => gate && typeof gate === "object" && !gate.ok)
    : [];
  const model = contract ?? body?.update?.contract;
  const issues = failures.length ? failures.flatMap((gate) => gate.issues ?? []) : body?.issues;
  if (Array.isArray(issues)) {
    const messages = [
      ...new Set(
        issues.flatMap((issue) => {
          if (
            typeof issue?.message !== "string" ||
            !issue.message.trim() ||
            skippedMessages.has(issue.message)
          )
            return [];
          const where =
            model && typeof issue.path === "string" ? describeIssuePath(model, issue.path) : null;
          const message = actionableMessages[issue.message] ?? issue.message;
          return [where ? `${where}: ${message}` : message];
        }),
      ),
    ];
    if (messages.length) {
      const extra = messages.length > 3 ? ` (+${messages.length - 3} more)` : "";
      return messages.slice(0, 3).join("\n") + extra;
    }
  }
  if (typeof body?.error === "string" && body.error.trim()) {
    // A message that already says what to do, or names the setting to change, stands alone.
    if (
      response.status >= 500 &&
      !/try again|contact support|check .*settings/i.test(body.error) &&
      !/\bset [A-Z][A-Z0-9_]{3,}\b/.test(body.error)
    )
      return `${body.error} Try again. If it keeps failing, contact support.`;
    return body.error;
  }
  if (failures.length)
    return `${failures.map((gate) => gateLabels[gate.gate] ?? "Data model validation").join(", ")} failed. Review the draft and try again.`;
  if (response.status === 403)
    return "You don’t have permission to do this. Ask an organization admin for access.";
  if (response.status === 404)
    return "This draft or project is no longer available. Return to Datasets and select it again.";
  if (response.status === 409)
    return "The draft or production changed. Refresh to review the latest changes before trying again.";
  if (response.status === 429) return "Too many requests. Wait a moment, then try again.";
  if ([502, 503, 504].includes(response.status))
    return `${fallback} The service is temporarily unavailable. Try again shortly.`;
  if (response.status >= 500) return `${fallback} Try again. If it keeps failing, contact support.`;
  return fallback;
}

/** Browser transport errors should explain recovery instead of exposing “Failed to fetch”. */
export function draftErrorMessage(error: unknown, fallback: string) {
  if (error instanceof Error) {
    const message = error.message;
    if (error.name === "TimeoutError") return "The request timed out. Try again.";
    if (error instanceof TypeError && /fetch|network|load failed/i.test(message))
      return "Could not connect. Check your internet connection and try again.";
    if (error instanceof SyntaxError)
      return "The server returned an unexpected response. Refresh and try again.";
    if (error instanceof TypeError) return fallback;
    if (message.trim()) return message;
  }
  return fallback;
}

/**
 * The JSON a draft request answers with, or a RequestError with the message to
 * show (see `errorOf` and `draftErrorMessage`) and the response's status, 0
 * when none came back. `json` is sent as the body, as a POST unless `method`
 * says otherwise; `contract` names the model a validation failure is about.
 */
export async function draftJson<T>(
  path: string,
  {
    draftId,
    json,
    method = json === undefined ? undefined : "POST",
    signal,
    fallback,
    contract,
  }: {
    draftId?: string | null;
    json?: unknown;
    method?: string;
    signal?: AbortSignal;
    fallback: string;
    contract?: unknown;
  },
): Promise<T> {
  let status = 0;
  try {
    const response = await draftFetch(draftId, path, {
      cache: "no-store",
      ...(method ? { method } : {}),
      json,
      signal,
    });
    status = response.status;
    if (!response.ok) throw new RequestError(await errorOf(response, fallback, contract), status);
    return (await response.json()) as T;
  } catch (failure) {
    // A caller that cancelled its request gets its own reason back.
    if (failure instanceof RequestError || signal?.aborted) throw failure;
    throw new RequestError(draftErrorMessage(failure, fallback), status);
  }
}
