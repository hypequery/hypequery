/** A gateway request ID: the UUID REST and MCP answers carry. */
const REQUEST_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** A pasted request ID, normalised; null for anything that isn't one. */
export function parseRequestId(value: string | null | undefined): string | null {
  const candidate = value?.trim().toLowerCase();
  return candidate && REQUEST_ID_PATTERN.test(candidate) ? candidate : null;
}

/** The Logs query parameter that opens one request in the side panel. */
export const REQUEST_LOG_PARAM = "request";

/** Where one request is explained in the app: Logs, with that request open. */
export function requestLogHref(requestId: string): string {
  return `/logs?${REQUEST_LOG_PARAM}=${encodeURIComponent(requestId)}`;
}
