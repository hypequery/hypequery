/** Why a request failed, in words to show. `status` is 0 when no response came back. */
export class RequestError extends Error {
  readonly status: number;
  /** The response's JSON, when it had any: some routes say more than `error`. */
  readonly body: unknown;

  constructor(message: string, status: number, body: unknown = null) {
    super(message);
    this.name = "RequestError";
    this.status = status;
    this.body = body;
  }
}

export const UNREACHABLE = "Couldn't reach hypequery. Check your connection and try again.";

/** `error` as our routes send it: a string from `/api`, `{ message }` from `/v1`. */
function errorIn(body: unknown): string | null {
  const error = (body as { error?: unknown } | null)?.error;
  const message =
    typeof error === "string" ? error : (error as { message?: unknown } | null)?.message;
  return typeof message === "string" && message ? message : null;
}

/** A request's method and JSON body, for `requestJson`. */
export const withJson = (method: string, body: unknown): RequestInit => ({
  method,
  body: JSON.stringify(body),
});

/**
 * The response's JSON, or a RequestError carrying its `error` message. A response
 * without a JSON body fails too, with `fallback` or the status as its message.
 * A body is sent as JSON.
 */
export async function requestJson<T>(
  url: string,
  init?: RequestInit,
  { fallback }: { fallback?: string } = {},
): Promise<T> {
  const headers = new Headers(init?.headers);
  if (init?.body && !headers.has("content-type")) headers.set("content-type", "application/json");
  const response = await fetch(url, { cache: "no-store", ...init, headers }).catch(
    (failure: unknown) => {
      // A caller that cancelled its request gets its own reason back.
      if (init?.signal?.aborted) throw failure;
      throw new RequestError(UNREACHABLE, 0);
    },
  );
  const body: unknown = await response.json().catch(() => null);
  if (!response.ok || body === null) {
    throw new RequestError(
      errorIn(body) ?? fallback ?? `Request failed (${response.status}).`,
      response.status,
      body,
    );
  }
  return body as T;
}
