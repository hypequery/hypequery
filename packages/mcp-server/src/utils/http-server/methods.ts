/** JSON-RPC methods answered from a principal's executor; everything else is protocol-only. */
const EXECUTOR_METHODS: ReadonlySet<string> = new Set(['tools/list', 'tools/call', 'prompts/list', 'prompts/get']);

function messageNeedsExecutor(message: unknown): boolean {
  if (typeof message !== 'object' || message === null) return false;
  const { method, id } = message as { method?: unknown; id?: unknown };
  return id !== undefined && typeof method === 'string' && EXECUTOR_METHODS.has(method);
}

/**
 * Whether a parsed request body asks for anything an executor answers. `initialize`,
 * `server/discover`, `ping` and notifications are answered by the protocol layer alone,
 * so they never reach the backend.
 */
export function needsExecutor(body: unknown): boolean {
  return Array.isArray(body) ? body.some(messageNeedsExecutor) : messageNeedsExecutor(body);
}
