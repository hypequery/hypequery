import { randomBytes, randomUUID } from "node:crypto";
import { REFUSAL_REASONS, type AccessRefusal } from "./access-refusals";
import { createGatewayInvocationRecord } from "./gateway-recorder";

/**
 * Refusals one instance records per project per minute. A caller holding a
 * genuine but expired token could otherwise replay it to fill a customer's
 * history; past the cap a refusal still gets its response, only unlogged.
 */
export const ACCESS_REFUSALS_PER_PROJECT_PER_MINUTE = 120;

const windows = new Map<string, { start: number; count: number }>();

function admitted(projectId: string, nowMs: number): boolean {
  const window = windows.get(projectId);
  if (!window || nowMs - window.start >= 60_000) {
    // Bounded: an old window is dropped whenever its project is seen again,
    // and the whole map whenever it grows past what one instance needs.
    if (windows.size > 10_000) windows.clear();
    windows.set(projectId, { start: nowMs, count: 1 });
    return true;
  }
  window.count += 1;
  return window.count <= ACCESS_REFUSALS_PER_PROJECT_PER_MINUTE;
}

/** Test seam: forget the per-project windows. */
export function resetAccessRefusalWindows() {
  windows.clear();
}

export interface AccessRefusalRequest {
  readonly transport: "rest" | "mcp";
  readonly method: string;
  readonly path: string;
}

/**
 * Records one refused request in its project's history, with the
 * specific cause as its failure code, so the customer's Logs say "Customer
 * disabled" where the caller only saw a 403. The response is the one the
 * caller already gets; nothing here changes it. Best effort, like every
 * request-log write.
 */
export async function recordAccessRefusal(
  refusal: AccessRefusal,
  request: AccessRefusalRequest,
  response: Response,
  now = Date.now(),
): Promise<void> {
  if (!admitted(refusal.projectId, now)) return;
  try {
    const record = createGatewayInvocationRecord(
      {
        requestId: randomUUID(),
        traceId: randomBytes(16).toString("hex"),
        projectId: refusal.projectId,
        transport: request.transport,
        operation: "access",
        method: request.method,
        path: request.path,
        cacheStatus: "not-applicable",
        actorKind: "credential",
        actorId: refusal.credentialId,
        tenantId: refusal.tenantId ?? null,
        tenantMcpGrantId: refusal.tenantMcpGrantId ?? null,
      },
      { endUserSubject: refusal.subject ?? null },
    );
    await record.finish(response, {
      outcomeCategory: REFUSAL_REASONS[refusal.code].outcomeCategory,
      failureCode: refusal.code,
    });
  } catch {
    // The refusal is answered whether or not it could be logged.
  }
}

/** The path a request was made to, without its query string. */
export function refusalPath(request: Request): string {
  return new URL(request.url).pathname;
}
