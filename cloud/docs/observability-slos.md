# Tracing, metrics and SLOs

The web service (`apps/web`) and the executor (`apps/executor`) can export
OpenTelemetry traces and metrics, matched to the queries in ClickHouse. This
page lists what is emitted, how to turn it on, and what to watch first.

## Turning it on

Export is opt-in. With no OTLP endpoint configured, neither app loads an
exporter, every span and instrument is a no-op, and tests and local development
need no collector. Both apps read the standard OpenTelemetry variables.

| Variable | Effect |
| --- | --- |
| `OTEL_EXPORTER_OTLP_ENDPOINT` | OTLP/HTTP base URL for traces and metrics (`/v1/traces` and `/v1/metrics` are appended). Required to export anything. |
| `OTEL_EXPORTER_OTLP_TRACES_ENDPOINT`, `OTEL_EXPORTER_OTLP_METRICS_ENDPOINT` | Per-signal endpoint; setting only one exports only that signal. |
| `OTEL_EXPORTER_OTLP_HEADERS` | Collector or vendor credentials (`key=value,...`). A secret: keep it in the service's env file. |
| `OTEL_TRACES_EXPORTER`, `OTEL_METRICS_EXPORTER` | `none` turns one signal off. |
| `OTEL_SDK_DISABLED` | `true` turns both off. |
| `OTEL_SERVICE_NAME`, `OTEL_RESOURCE_ATTRIBUTES` | Override the defaults `hypequery-cloud-web` and `hypequery-cloud-executor`. |
| `OTEL_TRACES_SAMPLER`, `OTEL_TRACES_SAMPLER_ARG` | Sampling. The default is `parentbased_always_on`. |
| `OTEL_METRIC_EXPORT_INTERVAL` | Metric export interval in ms (default 60000, minimum 1000). |

Web registers the SDK in `apps/web/src/instrumentation.ts` (Node.js runtime
only). Set the version and environment you want on every signal with
`OTEL_RESOURCE_ATTRIBUTES`. The executor registers the SDK first thing in
`server.ts` and flushes on shutdown, after the drain.

Neither app uses auto-instrumentation. Next.js adds its own request spans once
a provider is registered, and the gateway span nests under them. Otherwise
every span is one of those listed below.

## Correlation

- **Request ID.** The gateway still generates `x-hypequery-request-id` and
  returns it on every response. It reaches the executor in the envelope, is on
  every gateway and executor span as `hypequery.request_id`, and is in the
  request log.
- **Trace.** The gateway continues a caller's W3C `traceparent`. The caller's
  trace id is correlation only: it authorizes nothing and never replaces the
  request id. The gateway returns its own `traceparent` and sends the executor
  the context of its `hypequery.executor.call` span. Without an SDK it still
  continues the caller's trace id with a new span id. The request log's trace
  id is the same trace.
- **ClickHouse.** Every query an invocation sends carries
  `query_id = <requestId>:<n>`, numbered from 1 within the request. It is an
  HTTP parameter, not a setting, so `readonly = 1` users accept it. Find a
  request's queries with:

  ```sql
  SELECT query_id, type, query_duration_ms, read_rows, result_bytes, exception_code
  FROM system.query_log
  WHERE startsWith(query_id, '<requestId>:')
  ORDER BY event_time_microseconds
  ```

  Each query is also a `clickhouse.query` span with `db.clickhouse.query_id`.

A caller that sends a sampled `traceparent` makes a parent-based sampler record
its traces. If that cost matters, switch the gateway to a root-only
ratio sampler.

## Spans

| Span | Service | Kind | Notes |
| --- | --- | --- | --- |
| `hypequery.gateway.invocation` | web | server, or internal under the Next.js span | REST execute and MCP `query_dataset`, after authentication. Attributes: request id, transport, project id, draft, dataset, outcome, failure code, status. |
| `hypequery.executor.call` | web | client | Gateway-to-executor request. Outcome, status, response bytes. |
| `executor.invocation` | executor | server | Child of the gateway call. Request id, dataset, activation revision, outcome, failure code, status, response bytes, rows. |
| `executor.resolve_target` | executor | internal | Activation and release lookup in Postgres. |
| `executor.admission` | executor | internal | Organisation and project ids, outcome (`admitted`, `queue-full`, `queue-timeout`, `cancelled`), wait. |
| `executor.connection` | executor | internal | Pool reuse or build: opening the credential and the readonly probe. |
| `executor.semantic_query` | executor | internal | Compile, plan and execute in the data plane. Planning time is this span minus its children. |
| `clickhouse.query` | executor | client | One per query: query id, outcome. |

Attributes are an allow-list. No span or metric carries SQL, parameter values,
semantic arguments, tenant values, prompts, credentials, ClickHouse hostnames
or result rows. Errors record their class name (`error.type`) and never their
message, because ClickHouse errors quote SQL. The telemetry tests in both apps
assert this against in-memory exporters.

Next.js adds its own request and `fetch` spans once a provider is registered.
On the web side `RedactingSpanProcessor` reduces their URLs (`http.target`,
`http.url`, the span name) to the path and drops peer host and port, so query
strings (magic-link tokens, OAuth codes) and the internal executor host never
reach the collector.

## Metrics

Metric labels are closed sets. Request ids, tenants and organisations are span
attributes only, never metric labels.

| Metric | Type | Unit | Labels |
| --- | --- | --- | --- |
| `hypequery.gateway.request.duration` | histogram | s | `hypequery.transport` (`rest`, `mcp`), `hypequery.draft`, `hypequery.outcome`, `http.response.status_code` |
| `hypequery.gateway.executor.duration` | histogram | s | `hypequery.outcome` |
| `hypequery.gateway.executor.response.size` | histogram | By | `hypequery.outcome` |
| `hypequery.executor.invocation.duration` | histogram | s | `hypequery.outcome` |
| `hypequery.executor.admission.refusals` | counter | | `hypequery.admission.reason` (`queue-full`, `queue-timeout`, `in-flight-limit`, `draining`) |
| `hypequery.executor.admission.wait` | histogram | s | `hypequery.outcome` |
| `hypequery.executor.admission.in_flight` | gauge | | |
| `hypequery.executor.admission.queued` | gauge | | |
| `hypequery.clickhouse.query.duration` | histogram | s | `hypequery.outcome` (`success`, `error`, `cancelled`) |
| `hypequery.executor.response.size` | histogram | By | `hypequery.outcome` |
| `hypequery.executor.result.rows` | histogram | {row} | |

`hypequery.outcome` is the request-log outcome category (`success`,
`input-invalid`, `gateway-capacity`, `executor-unavailable`, and so on). Request
counts are the histograms' counts. The gateway metric covers authenticated
invocations, the ones with a request-log row. Unauthenticated refusals appear
only in the Next.js request spans and platform logs.

## SLIs

| SLI | Definition | Suggested starting objective |
| --- | --- | --- |
| Gateway availability | Share of `hypequery.gateway.request.duration` with an outcome other than `executor-unavailable`, `executor-failed`, `output-invalid` or `unexpected-internal-failure` | 99.5% over 28 days |
| Gateway latency | p95 and p99 of `hypequery.gateway.request.duration` for `outcome=success` | p95 under 1 s, p99 under 5 s |
| Executor saturation | `hypequery.executor.admission.refusals` per minute, compared with admitted invocations | Under 1% of invocations |
| ClickHouse latency | p95 of `hypequery.clickhouse.query.duration` for `outcome=success` | Tracked, not an SLO: customer ClickHouse is outside the app's control |
| Response size | p99 of `hypequery.executor.response.size` against the 8 MiB gateway ceiling | Alert above 75% of the ceiling |

Customer-caused outcomes (`input-invalid`, `not-found`, `stale-activation`,
`gateway-capacity`, `budget-exceeded`, `configuration-invalid`) do not count
against availability. Show them on the dashboard, because a rise is usually a
product or documentation problem.

## Suggested dashboard and alerts

Build these in whatever backend receives the OTLP export. Nothing here is
provisioned for you.

Dashboard rows:

1. Traffic and errors: gateway request rate by transport and outcome, and the
   availability SLI with its error budget.
2. Latency: gateway, gateway-to-executor and ClickHouse p50, p95 and p99. The
   gap between the gateway and executor-call histograms is gateway overhead.
3. Executor capacity: admission in-flight and queued per instance, refusals by
   reason, admission wait p95, and how many executors are ready.
4. Payloads: executor response size and rows, and the share of responses near
   the ceiling.

Alerts:

- availability burn rate above 14.4x over 1 h, or 6x over 6 h;
- any `queue-full` or `in-flight-limit` refusals sustained for 5 min
  (exhausted shared capacity);
- no ready executor (`/readyz` failing on every one);
- `executor-failed` or `unexpected-internal-failure` above 1% for 10 min;
- dropped request logs (`gateway_request_log_dropped_total` in the web logs);
- `draining` refusals outside a deploy window.
