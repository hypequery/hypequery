import type { RequestLogSummary as Summary } from "@/lib/request-logs/model";
import { formatDuration, formatRate, formatTokens } from "./request-log-format";

function Metric({ label, value, detail }: { label: string; value: string; detail?: string }) {
  return (
    <div className="min-w-0 px-4 py-3.5">
      <p className="text-base font-medium text-muted-foreground">{label}</p>
      <div className="mt-1.5 flex items-baseline gap-2">
        <p className="text-xl font-semibold">{value}</p>
        {detail ? <span className="text-base text-muted-foreground">{detail}</span> : null}
      </div>
    </div>
  );
}

/** This page of Logs in numbers. */
export function RequestLogSummary({
  summary,
  timeRange,
  tokens,
}: {
  summary: Summary;
  timeRange: string;
  /** Tokens this page's assistant turns used; null when it lists data requests. */
  tokens: number | null;
}) {
  return (
    <section
      aria-label="Request summary"
      className="grid divide-y divide-border border-b border-border sm:grid-cols-2 sm:divide-x sm:divide-y-0 xl:grid-cols-5"
    >
      <Metric
        label={tokens !== null ? "Turns" : "Requests"}
        value={summary.requestCount.toLocaleString()}
        detail={`${timeRange} · this page`}
      />
      <Metric label="Error rate" value={formatRate(summary.errorRate)} />
      <Metric label="P50 latency" value={formatDuration(summary.p50DurationMs)} />
      <Metric label="P95 latency" value={formatDuration(summary.p95DurationMs)} />
      {tokens !== null ? (
        <Metric label="Tokens" value={formatTokens(tokens)} detail="input + output" />
      ) : (
        <Metric
          label="Cache hit rate"
          value={formatRate(summary.cacheHitRate)}
          detail={summary.cacheHitRate === null ? "not enabled" : undefined}
        />
      )}
    </section>
  );
}
