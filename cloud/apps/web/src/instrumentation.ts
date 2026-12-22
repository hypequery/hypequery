/**
 * Next.js calls this once per server runtime at startup, and waits for it
 * before serving.
 *
 * A self-hosted instance checks its configuration and migrates its database
 * here (decision 0034 §10), and stops with the reason when it can't.
 *
 * Tracing and metrics export only when an OTLP endpoint is configured
 * (docs/observability-slos.md). Otherwise the SDK is never loaded and the
 * gateway's spans and instruments stay no-ops. The SDK is Node-only, so the
 * Edge runtime never imports it.
 */
export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;

  const { bootSelfHostedInstance } = await import("./lib/self-hosted/boot");
  await bootSelfHostedInstance();

  if (
    !process.env.OTEL_EXPORTER_OTLP_ENDPOINT &&
    !process.env.OTEL_EXPORTER_OTLP_TRACES_ENDPOINT &&
    !process.env.OTEL_EXPORTER_OTLP_METRICS_ENDPOINT
  ) {
    return;
  }
  const { registerWebTelemetry } = await import("./lib/telemetry/sdk");
  registerWebTelemetry(process.env);
}
