/**
 * The response's JSON, or an Error carrying its `error` message. A response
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
  const response = await fetch(url, { cache: "no-store", ...init, headers });
  const body = (await response.json().catch(() => null)) as (T & { error?: unknown }) | null;
  if (!response.ok || body === null) {
    throw new Error(
      typeof body?.error === "string"
        ? body.error
        : (fallback ?? `Request failed (${response.status}).`),
    );
  }
  return body;
}
