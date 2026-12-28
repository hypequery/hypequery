import { errorOf } from "@/lib/semantic-draft/client/fetch";

/** What a refused answer says besides its message, for the card or tile to act on. */
type Refusal = {
  /** The gateway request that was refused, so the card can link to it in Logs. */
  readonly requestId?: string;
  /** Which limit refused it. */
  readonly code?: string;
  /** Whether a second try can pass, e.g. when ClickHouse is busy. */
  readonly retryable?: boolean;
  /** No gateway slot was free for the whole wait: the tile asks again. */
  readonly busy?: true;
  readonly retryAfterSeconds?: number;
};

async function refusalOf(response: Response, requestId: string | undefined): Promise<Refusal> {
  const body = (await response
    .clone()
    .json()
    .catch(() => null)) as Record<string, unknown> | null;
  const id = requestId ?? (typeof body?.requestId === "string" ? body.requestId : undefined);
  const wait = Number(response.headers.get("retry-after"));
  return {
    ...(id ? { requestId: id } : {}),
    ...(typeof body?.code === "string" ? { code: body.code } : {}),
    ...(typeof body?.retryable === "boolean" ? { retryable: body.retryable } : {}),
    ...(response.status === 429 && body?.busy === true
      ? { busy: true, ...(wait > 0 ? { retryAfterSeconds: wait } : {}) }
      : {}),
  };
}

/**
 * Reads the response to a query run for an answer card or a dashboard tile:
 * its JSON and the gateway request behind it. A refusal throws an Error that
 * carries what the server said about it (`Refusal`).
 */
export async function readAnswer<T>(
  response: Response,
  failed: string,
): Promise<{ readonly body: T; readonly requestId?: string }> {
  const requestId = response.headers.get("x-hypequery-request-id") ?? undefined;
  if (!response.ok) {
    const refusal = await refusalOf(response, requestId);
    throw Object.assign(new Error(await errorOf(response, failed)), refusal);
  }
  return { body: (await response.json()) as T, ...(requestId ? { requestId } : {}) };
}
