import type { CloudExecutionOperation } from "@hypequery-app/execution-contract";
import type { GatewayCacheStatus, RequestLogOperation } from "./model";
import { fallbackOutcomeCategory, type RequestLogOutcomeCategory } from "./outcome";
import type { RecordGatewayRequestInput } from "./store";
import type { RequestLogFailureDetail, RequestLogOrigin } from "./failure-detail";

export interface InvocationStart {
  readonly requestId: string;
  readonly traceId: string;
  readonly projectId: string;
  readonly transport: "rest" | "mcp";
  readonly operation: RequestLogOperation;
  readonly datasetName?: string | null;
  readonly activationRevision?: string | null;
  readonly releaseIdentity?: string | null;
  readonly method: string;
  readonly path: string;
  /** The validated operation; only a dataset query or event operation is retained (`retainedRequestBody`). */
  readonly requestBody?: CloudExecutionOperation | null;
  readonly cacheStatus: GatewayCacheStatus;
  readonly actorKind: "session" | "credential";
  readonly actorId: string;
  readonly tenantId?: string | null;
  /** A member's query across every customer (decision 0022); logged, never metered per tenant. */
  readonly allCustomers?: boolean;
  /**
   * The end user's pseudonym (`usageSubjectHash`), never their subject.
   * `createGatewayInvocationRecord` derives it from the metering context, so
   * the ledger and the log always name the same end user the same way.
   */
  readonly endUserSubjectHash?: string | null;
  /** The tenant MCP grant the end user signed in with, if any. */
  readonly tenantMcpGrantId?: string | null;
  /** Set for staging traffic served from a draft. */
  readonly draftId?: string | null;
  /** The app screen that asked, e.g. a dashboard tile. */
  readonly origin?: RequestLogOrigin | null;
}

export interface InvocationRecord {
  readonly requestId: string;
  finish(response: Response, outcome?: InvocationOutcome): Promise<void>;
}

export interface InvocationOutcome {
  readonly outcomeCategory?: RequestLogOutcomeCategory;
  readonly failureCode?: string | null;
  /** Where the failure points: an input path, refused fields. */
  readonly failureDetail?: RequestLogFailureDetail | null;
  readonly responseRows?: number | null;
  /** The validated operation; only a dataset query or event operation is retained (`retainedRequestBody`). */
  readonly requestBody?: CloudExecutionOperation | null;
  readonly datasetName?: string | null;
  readonly activationRevision?: string | null;
  readonly releaseIdentity?: string | null;
}

export interface InvocationRecorderDependencies {
  readonly now?: () => Date;
  readonly write: (input: RecordGatewayRequestInput) => Promise<void>;
}

async function serializedResponseBytes(response: Response): Promise<number | null> {
  if (response.body === null) return 0;
  try {
    return (await response.clone().arrayBuffer()).byteLength;
  } catch {
    // A response may expose a disturbed or non-cloneable stream. Logging must
    // never consume the body the customer will receive just to measure it.
    return null;
  }
}

/**
 * Starts one customer-visible invocation record.
 *
 * The input is an allow-list: only a validated semantic query and operational
 * metadata can reach persistence. Credentials, provider errors, SQL, and
 * result rows have no field by which they can be stored. `finish` is idempotent
 * in memory and the database keeps request ID as its final at-most-once
 * boundary.
 */
export function createInvocationRecord(
  input: InvocationStart,
  dependencies: InvocationRecorderDependencies,
): InvocationRecord {
  const now = dependencies.now ?? (() => new Date());
  const write = dependencies.write;
  const startedAt = now();
  let finished = false;

  return Object.freeze({
    requestId: input.requestId,
    async finish(response: Response, outcome: InvocationOutcome = {}): Promise<void> {
      if (finished) return;
      finished = true;
      const responseBytes = await serializedResponseBytes(response);
      const completedAt = now();
      await write({
        ...input,
        ...outcome,
        status: response.status,
        outcomeCategory: outcome.outcomeCategory ?? fallbackOutcomeCategory(response.status),
        durationMs: completedAt.getTime() - startedAt.getTime(),
        responseBytes,
        startedAt,
        completedAt,
      });
    },
  });
}
