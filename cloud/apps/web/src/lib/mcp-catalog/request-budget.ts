export const MCP_REQUEST_TIMEOUT_MS = 30_000;
/**
 * An MCP `ask` call's whole exchange: an assistant turn with its
 * queries, which the other tools' 30 seconds can't hold.
 */
export const MCP_ASK_TIMEOUT_MS = 120_000;
export const MCP_MAX_REQUEST_BYTES = 1024 * 1024;
export const MCP_MAX_RESPONSE_BYTES = 1024 * 1024;

export function resolveMcpTimeout(value = MCP_REQUEST_TIMEOUT_MS): number {
  if (!Number.isSafeInteger(value) || value < 1 || value > MCP_REQUEST_TIMEOUT_MS) {
    throw new RangeError("MCP timeout must be an integer from 1 through 30000 milliseconds.");
  }
  return value;
}

/**
 * Runs `operation` until `timeoutMs` after it started. `extendTo` moves the
 * deadline to a total of up to `MCP_ASK_TIMEOUT_MS` from the start, never earlier.
 */
export async function withMcpDeadline<T>(
  requestSignal: AbortSignal,
  timeoutMs: number,
  operation: (signal: AbortSignal, extendTo: (totalMs: number) => void) => Promise<T>,
): Promise<T> {
  const controller = new AbortController();
  const cancel = () => controller.abort(requestSignal.reason);
  const started = Date.now();
  let deadline = timeoutMs;
  const expire = () => controller.abort(new Error("MCP deadline exceeded."));
  let timer = setTimeout(expire, timeoutMs);
  const extendTo = (totalMs: number) => {
    const next = Math.min(totalMs, MCP_ASK_TIMEOUT_MS);
    if (next <= deadline || controller.signal.aborted) return;
    deadline = next;
    clearTimeout(timer);
    timer = setTimeout(expire, Math.max(0, started + next - Date.now()));
  };
  if (requestSignal.aborted) cancel();
  else requestSignal.addEventListener("abort", cancel, { once: true });
  let removeAbort = () => {};
  const aborted = new Promise<never>((_, reject) => {
    const onAbort = () => reject(controller.signal.reason);
    if (controller.signal.aborted) onAbort();
    else controller.signal.addEventListener("abort", onAbort, { once: true });
    removeAbort = () => controller.signal.removeEventListener("abort", onAbort);
  });
  try {
    return await Promise.race([aborted, operation(controller.signal, extendTo)]);
  } finally {
    clearTimeout(timer);
    requestSignal.removeEventListener("abort", cancel);
    removeAbort();
  }
}
