export interface CloudTraceContext {
  readonly traceId: string;
  /** The span this context names: the caller's span, or the one about to make a call. */
  readonly spanId: string;
  /** W3C trace flags as two hex digits; `01` means sampled. */
  readonly traceFlags: string;
  readonly traceparent: string;
}

const TRACEPARENT = /^00-([0-9a-f]{32})-([0-9a-f]{16})-([0-9a-f]{2})$/;
const ALL_ZERO_TRACE_ID = "0".repeat(32);
const ALL_ZERO_SPAN_ID = "0".repeat(16);

function context(traceId: string, spanId: string, traceFlags: string): CloudTraceContext {
  return Object.freeze({
    traceId,
    spanId,
    traceFlags,
    traceparent: `00-${traceId}-${spanId}-${traceFlags}`,
  });
}

export function parseCloudTraceparent(value: string | null | undefined): CloudTraceContext | null {
  const normalized = value?.trim().toLowerCase();
  const match = normalized?.match(TRACEPARENT);
  if (!match || match[1] === ALL_ZERO_TRACE_ID || match[2] === ALL_ZERO_SPAN_ID) return null;
  return context(match[1]!, match[2]!, match[3]!);
}

/** Formats a trace and span id as a W3C `traceparent`, refusing invalid ids. */
export function formatCloudTraceparent(
  traceId: string,
  spanId: string,
  traceFlags: number,
): CloudTraceContext | null {
  return parseCloudTraceparent(
    `00-${traceId}-${spanId}-${(traceFlags & 0xff).toString(16).padStart(2, "0")}`,
  );
}

function randomBytes(size: number): Uint8Array {
  return globalThis.crypto.getRandomValues(new Uint8Array(size));
}

function hex(bytes: Uint8Array): string {
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function spanIdFrom(bytes: (size: number) => Uint8Array) {
  const spanId = hex(bytes(8));
  return spanId === ALL_ZERO_SPAN_ID ? `1${spanId.slice(1)}` : spanId;
}

export function createCloudTraceContext(bytes: (size: number) => Uint8Array = randomBytes) {
  let traceId = hex(bytes(16));
  if (traceId === ALL_ZERO_TRACE_ID) traceId = `1${traceId.slice(1)}`;
  return context(traceId, spanIdFrom(bytes), "01");
}

/**
 * A new span in the caller's trace: same trace id and sampling decision, a span
 * id of its own. Used when no tracing SDK is running, so an incoming
 * `traceparent` still continues rather than being replaced.
 */
export function childCloudTraceContext(
  parent: CloudTraceContext,
  bytes: (size: number) => Uint8Array = randomBytes,
): CloudTraceContext {
  return context(parent.traceId, spanIdFrom(bytes), parent.traceFlags);
}
