import type { RequestLogOutcomeCategory } from "./outcome";

export type GatewayInvocationEvent = Readonly<{
  event: "gateway_invocation_recorded" | "gateway_invocation_record_dropped";
  requestId: string;
  traceId: string;
  status: number;
  outcomeCategory: RequestLogOutcomeCategory;
}>;

let droppedRecords = 0;
let activeRecords = 0;

export function markGatewayInvocationStarted(correlation: {
  readonly requestId: string;
  readonly traceId: string;
}) {
  activeRecords += 1;
  console.info("Gateway invocation started.", {
    event: "gateway_invocation_started",
    metric: "gateway_request_log_active",
    value: activeRecords,
    ...correlation,
  });
}

export function emitGatewayInvocationRecorded(event: Omit<GatewayInvocationEvent, "event">) {
  activeRecords = Math.max(0, activeRecords - 1);
  console.info("Gateway invocation recorded.", {
    event: "gateway_invocation_recorded",
    ...event,
  } satisfies GatewayInvocationEvent);
}

export function emitGatewayInvocationDropped(event: Omit<GatewayInvocationEvent, "event">) {
  droppedRecords += 1;
  activeRecords = Math.max(0, activeRecords - 1);
  console.error("Gateway request log failed.", {
    event: "gateway_invocation_record_dropped",
    metric: "gateway_request_log_dropped_total",
    value: 1,
    total: droppedRecords,
    ...event,
  });
}

export function gatewayInvocationMetricSnapshot() {
  return Object.freeze({ droppedRecords, activeRecords });
}

export function resetGatewayInvocationMetricsForTest() {
  droppedRecords = 0;
  activeRecords = 0;
}
