import type { InvocationOutcome } from "@/lib/request-logs/recorder";
import type { PlanUsage } from "@/lib/usage-metering/plan-usage";
import { MeteringUnavailableError } from "@/lib/usage-metering/recorder";
import type { CloudGatewayExecutionPermit } from "../limits/execution-limiter";
import { finalOutcome, quotaSettlement, UNSETTLED_OUTCOME, type FinalOutcome } from "./settle";
import type { GatewayExecutionLimiter, GatewayLimiterScope } from "../limits/shared-limiter";
import { acquireWithWait } from "./slot-wait";

/**
 * How a dataset query is admitted and settled, the same on REST and MCP. Each
 * surface keeps its own answers: a 429 or a tool error, its envelopes and its
 * wording. Quota settlement itself is `settle.ts`.
 */

/** What a query that ran but couldn't be billed tells its caller, on either surface. */
export const METERING_UNAVAILABLE_MESSAGE =
  "Usage metering is temporarily unavailable. Retry this request shortly.";

/**
 * A request's record. A gateway record's `finish` reports the organisation's
 * plan usage after a billable success (`createGatewayInvocationRecord`).
 */
export interface GatewayInvocation {
  readonly requestId: string;
  finish(response: Response, outcome?: InvocationOutcome): Promise<PlanUsage | null | void>;
}

type Invocation = Pick<GatewayInvocation, "finish">;

/**
 * Runs `run` and, if it throws, ends the request's record as the app's own
 * failure before re-throwing: every record started is finished, however the
 * request ends, so request history and the active-records gauge never leak
 * one.
 */
export async function finishOnThrow<T>(
  invocation: Invocation | undefined,
  run: () => Promise<T>,
): Promise<T> {
  try {
    return await run();
  } catch (error) {
    await invocation
      ?.finish(new Response(null, { status: 500 }), {
        outcomeCategory: "unexpected-internal-failure",
        failureCode: "HQ_CLOUD_GATEWAY_INTERNAL_FAILURE",
      })
      .catch(() => undefined);
    throw error;
  }
}

/**
 * Admits one query through the gateway limiter, runs it and settles its quota.
 * A burst waits for a free slot; rate and quota limits refuse at once
 * (`refused`), and a caller that went away (`signal`) stops waiting. Once
 * admitted, `run` answers the query and ends its record with `finish`; the
 * quota is settled from what the caller finally receives (`quotaSettlement`):
 * the outcome `finish` recorded, or a metering failure that replaces it
 * (`meteringUnavailable`). Anything that throws before the record is ended is
 * the app's own failure and gives the quota back.
 */
export async function admitAndSettle<T>(input: {
  readonly limiter: GatewayExecutionLimiter;
  readonly scope: GatewayLimiterScope;
  readonly signal?: AbortSignal;
  readonly invocation: Invocation | undefined;
  readonly refused: (
    permit: Extract<CloudGatewayExecutionPermit, { allowed: false }>,
  ) => Promise<T>;
  /** `finish` returns the plan usage to tell the caller about, if any. */
  readonly run: (
    finish: (response: Response, outcome?: InvocationOutcome) => Promise<PlanUsage | null>,
  ) => Promise<T>;
  readonly meteringUnavailable: (error: MeteringUnavailableError) => T;
}): Promise<T> {
  const permit = await acquireWithWait(
    input.limiter,
    input.scope,
    input.signal ? { signal: input.signal } : {},
  );
  if (!permit.allowed) return input.refused(permit);
  let settled: FinalOutcome = UNSETTLED_OUTCOME;
  try {
    return await input.run(async (response, outcome) => {
      const usage = await input.invocation?.finish(response, outcome);
      settled = finalOutcome(response.status, outcome);
      return usage ?? null;
    });
  } catch (error) {
    if (!(error instanceof MeteringUnavailableError)) throw error;
    settled = { outcomeCategory: "executor-unavailable", failureCode: error.code };
    return input.meteringUnavailable(error);
  } finally {
    permit.release(quotaSettlement(settled));
  }
}
