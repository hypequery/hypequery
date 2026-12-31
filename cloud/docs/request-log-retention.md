# Request-log retention

Request logs are kept for seven days by default in the instance's own Postgres,
in two tables: `gateway_request_log` (REST and MCP data requests) and
`assistant_request_log` (assistant turns). With an enterprise licence an
organisation can set its own period, from 1 to 365 days: see
[custom periods](./data-retention.md#custom-periods).

A `gateway_request_log` row stores the validated semantic query in
`request_body`, **filter values included**. If your callers filter on personal
data (an email address, a customer name), those values sit in this table for
as long as the row does. Response rows, headers and URL query strings are never
stored.

## How old rows are deleted

On a self-hosted instance the web service deletes them itself. Its scheduler
(`apps/web/src/lib/self-hosted/scheduler.ts`) runs the `request-log-retention`
job (`apps/web/src/lib/self-hosted/jobs.ts`) every hour, over the web
service's own database connection (`DATABASE_URL`). Nothing else needs to be
set up, and cleanup does not depend on someone opening the Logs page.

- The job deletes both tables in bounded batches of 5,000 rows, so it never
  holds one large transaction. It looks project by project through the
  `(project_id, started_at)` index, so rows an organisation keeps for longer
  are not scanned on every run.
- A row can outlive its period by up to an hour. The Logs page and `logs.query`
  do not show a row past its period even before the job has removed it.
- The job reads only `request_id`, `project_id` and `started_at`, with each
  project's organisation and its saved period, and returns a deleted-row count.
  It never reads or logs row contents, request IDs, tenant IDs or actor
  metadata.
- A failed run leaves rows in place and is tried again within the hour; the
  next successful run resumes from the oldest remaining row. The web
  service's log names a failed job, and the `scheduled_job` table holds each
  job's `last_finished_at` and `last_error` (the error's name, never its
  message).
- With several web replicas the job still runs once: a replica takes a lease
  in `scheduled_job` before it runs.

The scheduler starts only in a production server (`NODE_ENV=production`). A
development server (`pnpm dev`) deletes nothing on its own.

### Running it by hand

`apps/web/scripts/cleanup-request-logs.mjs` is the same code as a standalone
script, for a development database or a one-off run. It needs a checkout of
this repository with dependencies installed, and
`REQUEST_LOG_RETENTION_DATABASE_URL` set to a Postgres connection string:

```bash
REQUEST_LOG_RETENTION_DATABASE_URL=postgres://… pnpm --filter @hypequery-app/web request-logs:cleanup
```

It prints one line with the number of rows deleted. The role in that URL needs
`SELECT` on `request_id`, `project_id` and `started_at`, and `DELETE`, on both
tables, and `SELECT` on `project` and `organization_retention`; it does not need
to read `request_body`. Running it while the scheduler is also running is safe.

## Validated bodies only

`request_body` only ever holds a query that passed semantic validation.

- The recorder validates the body again at the point of storage
  (`retainedRequestBody` in `apps/web/src/lib/request-logs/semantic-body.ts`):
  a dataset query, a funnel or a retention is kept, and anything else is
  stored as null with its outcome row intact.
- `request_body_validated` is set only when a validated body is stored. A
  database trigger (`clear_unvalidated_request_log_body_before_write`) nulls
  the body of any row written without the flag.
- The Logs read path returns a body only when the flag is set, and only to a
  viewer with `logs:view-bodies` (Developers and Admins).

A validated query is the caller's own input: dataset, dimensions, measures,
filters with their values, ordering and limits. Validation checks its shape,
not whether a filter value is personal data.

## Delivery guarantee

Request history is best-effort, not a durable audit or billing ledger. Each
logged REST or MCP call attempts one row keyed by its request ID; the primary
key and `ON CONFLICT DO NOTHING` keep a retried write from
adding a second row. The gateway waits at most one second
(`REQUEST_LOG_COMPLETION_TIMEOUT_MS`) for that write. If the write fails or
misses the deadline, the caller's response is returned unchanged and the
gateway logs `gateway_invocation_record_dropped` with the
`gateway_request_log_dropped_total` metric, carrying the request and trace IDs.
A write that misses the deadline may still land later, so the dropped counter
is an upper bound on missing rows. So the Logs page may not hold every request. The durable count is
`usage_meter_event` ([usage metering](./usage-metering.md)).

## End users in request history

Requests made for a tenant's end user (a minted embed token or customer JWT
on REST or MCP, or a tenant MCP sign-in) are logged under that user, not only
under the credential they act under.

- **What is stored.** `actor_kind` and `actor_id` name the credential (the
  minting key or the issuer's app-kept credential). Beside it,
  `end_user_subject_hash` holds the usage ledger's pseudonym
  (`usageSubjectHash`: SHA-256 over project, tenant and subject; see
  [usage metering](./usage-metering.md#tenant-and-end-user)), and
  `tenant_mcp_grant_id` the grant a sign-in token belongs to. The gateway
  recorder computes the digest once from the metering context and hands it to
  both the ledger and the log, so `InvocationStart` never carries the raw
  subject, and the store drops any value that is not a 64-character hex
  digest.
- **Why not the subject.** The subject is your
  identifier for your user, often an email, and a log readable by
  every Developer is a wider audience than the grant list. The log stores only
  the pseudonym, which is not the subject.
- **How an Admin recognises a user.** A pseudonym alone means little, so the
  Logs page and the tenant activity view join a row's grant (same project and
  tenant only) and show the grant's `subject_label`, the email or name from
  the ID token, to viewers with `embed:manage`: the people who already see
  that label on the customer's page in Settings. Nothing is copied into the
  log: a grant deleted with its permission set takes its label with it, and
  the row falls back to the pseudonym. Everyone else sees `User` and the first
  eight hex digits.
- **Users without a grant.** Minted-token and customer-JWT users have no label
  to join, so Logs shows them by pseudonym only. You hold the subject and the
  digest is unkeyed, so you can compute a user's pseudonym yourself (the
  formula is in `apps/web/src/lib/usage-metering/subject.ts`) and filter Logs
  with `?user=<digest>`. As with the ledger, someone who can read logs and
  guesses a subject can confirm the guess.

### Discovery calls and refusals

`list_datasets` and `get_dataset_schema` on MCP are logged as operations
`dataset-list` and `dataset-schema` (paths `/list_datasets`,
`/get_dataset_schema`; a schema read records its dataset name), so a tenant's
whole session is visible. They are never billed: `createGatewayInvocationRecord`
meters only `dataset-query` and `event-query` (`isBillableOperation`), whatever
the outcome. They are also left out of the gateway request-duration metric,
which measures queries.

A request refused before it reached a dataset (an expired token, a disabled
customer) is logged as operation `access` once it has proved which project it
belongs to, with the cause in `failure_code`; see
[tenant failure modes](./tenant-failure-modes.md). At most 120 refusals per
project per minute are recorded by each web process.

### Per-tenant activity

Logs takes `?tenant=<key>` (and `?user=<digest>`). Filtered to a tenant, it
shows that tenant's calls, queries, discovery calls, distinct users, errors by
code, datasets used and its users for the selected range (an hour up to
the whole period), from request history, with the same project-first filter as
the list (`requestLogFilter`). A customer's page in Settings links to it. Like
the history it reads, the view is best-effort; the usage ledger stays the
billing record.

## Assistant turns

The app's chat (draft and Published) and embedded chat each record one row per
turn in `assistant_request_log`, shown on Logs under the source filter's
**App chat** and **Embedded chat** options, with the same page permission
(`workspace:view`) and project-first filter as data requests. The same
`request-log-retention` job deletes them on the same period.

- **Stored.** Organisation (read from the project in the insert, so a row
  can't name another organisation), project, surface, draft and thread IDs,
  the actor (a member's user ID, or for an end user the credential their
  token acted under plus the ledger pseudonym, never the subject), tenant,
  model, model requests, input, output and cache token counts, each tool
  call's name, `ok`/`error` outcome and the gateway request IDs its queries
  were logged under, HTTP status, a closed outcome (`success`,
  `limit-reached`, `rejected`, `refused`, `truncated`, `cancelled`,
  `failed`), a closed error code, and timings.
- **Never stored.** The member's or end user's message, the model's reply or
  thinking, tool inputs (including query titles and filters) and results.
  There is no column for them; a tool name that is not a short lowercase
  identifier becomes `unknown-tool`, and an error code or model name that
  isn't a short closed token is dropped, so text the model writes can't reach
  the table. The validated semantic query of a tool's data request, filter
  values included, is in that request's `gateway_request_log` row, which the
  turn links to by request ID.
- **Which requests.** A turn is logged once the caller is authenticated and
  the message is valid: turns that ran, and turns refused before the model
  ran (a usage limit, or a busy, full or missing thread). Thread listing,
  reads and deletes are not turns.
- **Delivery.** Best-effort like data requests: the write waits at most
  `REQUEST_LOG_COMPLETION_TIMEOUT_MS`, and a failure logs
  `assistant_request_record_dropped` (`assistant_request_log_dropped_total`)
  with the request ID and surface only.

The message and reply themselves are stored with the chat thread, not here;
see [data retention](./data-retention.md).
