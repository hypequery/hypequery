import { createInvocationRecord, type InvocationOutcome, type InvocationStart } from "./recorder";
import { withRequestLogDeadline } from "./deadline";
import { recordGatewayRequest } from "./store";
import { fallbackOutcomeCategory } from "./outcome";
import {
  emitGatewayInvocationDropped,
  emitGatewayInvocationRecorded,
  markGatewayInvocationStarted,
} from "./operational";
import { METERING_UNAVAILABLE_CODE, recordBillableUsage } from "@/lib/usage-metering/recorder";
import { observePlanUsage, type PlanUsage } from "@/lib/usage-metering/plan-usage";
import { datasetExecutionAllowance } from "@/lib/limits/execution-allowance";
import { usageSubjectHash } from "@/lib/usage-metering/subject";
import {
  annotateGatewayOutcome,
  recordGatewayRequest as recordGatewayRequestMetric,
} from "@/lib/telemetry/gateway";

/**
 * The end user's raw subject. Kept apart from `InvocationStart`, which
 * is spread into request history: the subject itself must never reach the
 * request log. Both the ledger and the log store only its digest,
 * computed here once so the two always agree.
 */
export interface GatewayMeteringContext {
  readonly endUserSubject?: string | null;
}

/**
 * Whether an invocation can ever be billed. Only a dataset query, or an event
 * query (funnel, retention), runs against the warehouse; discovery
 * (`dataset-list`, `dataset-schema`) is logged for history but never reaches
 * the ledger, whatever its outcome.
 */
export function isBillableOperation(operation: InvocationStart["operation"]): boolean {
  return operation === "dataset-query" || operation === "event-query";
}

/**
 * An invocation whose `finish` reports the organisation's plan usage after a
 * billable execution: null for anything not billed, for the trial,
 * and always for an embedded end user or tenant grant, to whom the
 * organisation's usage is not theirs to see.
 */
export interface GatewayInvocationRecord {
  readonly requestId: string;
  finish(response: Response, outcome?: InvocationOutcome): Promise<PlanUsage | null>;
}

/** Binds the pure invocation lifecycle to the app request-log store. */
export function createGatewayInvocationRecord(
  input: Omit<InvocationStart, "endUserSubjectHash">,
  metering: GatewayMeteringContext = {},
): GatewayInvocationRecord {
  const subjectHash = metering.endUserSubject
    ? usageSubjectHash(input.projectId, input.tenantId, metering.endUserSubject)
    : null;
  const record = createInvocationRecord(
    { ...input, endUserSubjectHash: subjectHash },
    { write: recordGatewayRequest },
  );
  markGatewayInvocationStarted({ requestId: record.requestId, traceId: input.traceId });
  const startedAt = performance.now();
  let finished = false;
  return Object.freeze({
    requestId: record.requestId,
    async finish(response: Response, outcome?: InvocationOutcome): Promise<PlanUsage | null> {
      if (finished) return null;
      finished = true;
      const outcomeCategory = outcome?.outcomeCategory ?? fallbackOutcomeCategory(response.status);
      // Every REST and MCP invocation path ends here, so this is the one place
      // the request metric and the span's outcome are recorded: with
      // what the caller actually receives, which a metering failure changes.
      const observe = (status: number, category: string, failureCode?: string | null) => {
        // The request metric measures queries; discovery answers from memory
        // and would only flatten its latency distribution.
        if (isBillableOperation(input.operation)) {
          recordGatewayRequestMetric({
            transport: input.transport,
            draft: Boolean(input.draftId),
            status,
            outcomeCategory: category,
            durationSeconds: (performance.now() - startedAt) / 1_000,
          });
        }
        annotateGatewayOutcome({
          outcomeCategory: category,
          failureCode: failureCode ?? null,
          datasetName: outcome?.datasetName ?? input.datasetName ?? null,
        });
      };
      // Billing is independent of best-effort request history. A confirmed
      // executor success must reach the durable ledger before its result is
      // acknowledged. Failures, cancellation, unknown outcomes and cache hits
      // have zero billable units under the initial policy.
      let planUsage: PlanUsage | null = null;
      if (
        isBillableOperation(input.operation) &&
        outcome?.outcomeCategory === "success" &&
        response.ok &&
        input.cacheStatus !== "hit"
      ) {
        // The plan this execution was admitted under, from the allowance's
        // cache (no query), so its overage counts against that allowance.
        //Uncached, the month's last recorded allowance is used.
        const plan = datasetExecutionAllowance().billablePlan(input.projectId);
        let count;
        try {
          count = await recordBillableUsage({
            requestId: input.requestId,
            traceId: input.traceId,
            projectId: input.projectId,
            transport: input.transport,
            completedAt: new Date(),
            tenantKey: input.tenantId ?? null,
            subjectHash,
            ...(plan ? { plan } : {}),
          });
        } catch (error) {
          // No category of its own (the category set is persisted and
          // filtered on): an outage on the app's side, told apart by its code.
          observe(503, "executor-unavailable", METERING_UNAVAILABLE_CODE);
          // The caller is refused with this request's ID, so history still
          // gets its row: the 503 they receive, with no rows. A failed
          // write is counted as dropped and never replaces the metering error.
          const refused = {
            requestId: record.requestId,
            traceId: input.traceId,
            status: 503,
            outcomeCategory: "executor-unavailable",
          } as const;
          try {
            await withRequestLogDeadline(
              record.finish(new Response(null, { status: 503 }), {
                ...outcome,
                outcomeCategory: "executor-unavailable",
                failureCode: METERING_UNAVAILABLE_CODE,
                responseRows: null,
              }),
            );
            emitGatewayInvocationRecorded(refused);
          } catch {
            emitGatewayInvocationDropped(refused);
          }
          throw error;
        }
        // Past the allowance the execution is still served; it is counted as
        // overage and the caller is warned.
        const usage = observePlanUsage(count);
        if (!subjectHash) planUsage = usage;
      }
      observe(response.status, outcomeCategory, outcome?.failureCode);
      try {
        await withRequestLogDeadline(record.finish(response, outcome));
        emitGatewayInvocationRecorded({
          requestId: record.requestId,
          traceId: input.traceId,
          status: response.status,
          outcomeCategory,
        });
      } catch {
        // Logging is best-effort product telemetry. A database failure must not
        // replace or delay the bounded customer response with another failure.
        emitGatewayInvocationDropped({
          requestId: record.requestId,
          traceId: input.traceId,
          status: response.status,
          outcomeCategory,
        });
      }
      return planUsage;
    },
  });
}
