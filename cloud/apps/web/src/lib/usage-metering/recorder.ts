import type { MonthlyExecutionCount } from "./plan-usage";
import type { BillableUsageInput } from "./store";

export const USAGE_WRITE_TIMEOUT_MS = 2_000;
export const USAGE_WRITE_ATTEMPTS = 2;
/** How long the final read-back of an uncertain write may take. */
export const USAGE_READBACK_TIMEOUT_MS = 1_000;

/** `MeteringUnavailableError`'s code, as the caller's 503 and tool error name it. */
export const METERING_UNAVAILABLE_CODE = "HQ_CLOUD_METERING_UNAVAILABLE";

export class MeteringUnavailableError extends Error {
  readonly code = METERING_UNAVAILABLE_CODE;

  constructor() {
    super("Usage metering is temporarily unavailable.");
    this.name = "MeteringUnavailableError";
  }
}

function deadline<T>(operation: Promise<T>, timeoutMs: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([
    operation,
    new Promise<T>((_, reject) => {
      timer = setTimeout(() => reject(new MeteringUnavailableError()), timeoutMs);
    }),
  ]).finally(() => clearTimeout(timer));
}

export interface BillableUsageRecorderDependencies {
  /** Returns the organisation's month after a new row; nothing for a duplicate. */
  readonly write?: (input: BillableUsageInput) => Promise<MonthlyExecutionCount | undefined | void>;
  /** Whether the ledger holds this request's row: the read-back of an uncertain write. */
  readonly recorded?: (input: BillableUsageInput) => Promise<boolean>;
}

/**
 * Retry an uncertain commit with the same request ID. The ledger's unique key
 * makes delayed or duplicate delivery one unit, never two.
 *
 * A write that timed out may still commit, and a caller refused with a 503
 * retries under a new request ID, which would bill the same query twice. So
 * before giving up, the ledger is read back by request ID (bounded), and a
 * write still in flight that lands meanwhile counts too: either means the
 * unit is recorded and the result can be acknowledged.
 *
 * Residual risk: a write that commits only after the read-back window (both
 * attempts and the read-back each past their deadline) is still refused, and
 * a retry then bills that query twice. Bounded by the deadlines above, and
 * visible as two ledger rows with different request IDs for one trace.
 *
 * Returns the organisation's month after this execution when this call
 * wrote the row; nothing when a retry or the read-back found it already there.
 */
export async function recordBillableUsage(
  input: BillableUsageInput,
  dependencies: BillableUsageRecorderDependencies = {},
): Promise<MonthlyExecutionCount | undefined> {
  const write =
    dependencies.write ??
    (async (event: BillableUsageInput) => (await import("./store")).insertBillableUsage(event));
  const recorded =
    dependencies.recorded ??
    (async (event: BillableUsageInput) => (await import("./store")).billableUsageRecorded(event));
  const inFlight: Promise<MonthlyExecutionCount | undefined | void>[] = [];
  for (let attempt = 0; attempt < USAGE_WRITE_ATTEMPTS; attempt += 1) {
    const written = write(input);
    inFlight.push(written);
    try {
      return (await deadline(written, USAGE_WRITE_TIMEOUT_MS)) ?? undefined;
    } catch {
      // A timed-out write may have committed. Retry with the same key.
    }
  }
  try {
    await deadline(
      Promise.any([
        ...inFlight,
        recorded(input).then((found) => {
          if (!found) throw new MeteringUnavailableError();
        }),
      ]),
      USAGE_READBACK_TIMEOUT_MS,
    );
    return undefined;
  } catch {
    throw new MeteringUnavailableError();
  }
}
