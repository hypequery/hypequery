# Data retention and redaction

What a self-hosted hypequery instance stores, where, for how long, what
deletes it, and what leaves the machine.

You run the instance, so you are the data controller for everything in it.
All of it is stored in the instance's own Postgres (`DATABASE_URL`). The
hypequery project receives none of it except the [telemetry](./self-hosting/telemetry.md)
report, which holds bucketed counts and no content. Use this page as the
source for your own privacy notice.

The periods below are the defaults, on every instance. With an
[enterprise licence](./self-hosting/licence.md), an organisation can set its
own for request logs, chats and the audit log: see
[Custom periods](#custom-periods). The rest are fixed.

## Principles

- **Keep the shortest period the product needs.** Anything kept for a period is
  deleted by a scheduled job inside the web service, not by someone
  remembering to.
- **Deleting a container deletes its contents.** Deleting a draft, project,
  organisation or a customer's tenant removes the data it holds, by foreign-key
  cascade or by the retention job for data with no foreign key. The exceptions
  are listed under [When something is deleted](#when-something-is-deleted).
- **Credentials are kept out of transcripts, logs and the model.** The app's
  own credentials are never put in a prompt. Credentials a person pastes into
  chat are replaced before storage and before the model sees them, when their
  format is recognised.
- **The model sees what you allowed.** Example values pass your
  [sample policy](./assistant-sample-policy.md); query history passes the
  [query-history boundary](./onboarding-query-history.md).
- **Usage history outlives what it names.** It holds no query contents and
  names end users only by pseudonym.

## Summary

Job names are the scheduler's; see [Retention jobs](#retention-jobs).

| Data class | Where | Retention | How it is deleted |
| --- | --- | --- | --- |
| Request logs | `gateway_request_log` | 7 days by default ([custom](#custom-periods)) | `request-log-retention` job, hourly; with the project |
| Assistant request logs | `assistant_request_log` | 7 days by default, with request logs | `request-log-retention` job, hourly; with the project or organisation |
| The app's assistant chats | `assistant_thread` | 90 days after last use by default ([custom](#custom-periods)) | `thread-retention` job, daily; with the draft (draft chats); delete in the UI |
| Embedded chat threads | `embed_thread`, `embed_thread_message` | 90 days after last use by default, with the app's chats; from 1 day after the end user deletes it | `thread-retention` job, daily; tenant removal; with the project |
| Chat turn records | `chat_turn_record`, `chat_turn_event` | With their thread | Cascade from the thread |
| Embedded daily message counters | `embed_message_usage` | 90 days | `thread-retention` job |
| Embedded analyses | `embed_analysis`, `embed_analysis_version` | Until the end user deletes it | Delete in the embed; with the tenant; with the project |
| Dashboards | `cloud_dashboard`, `cloud_dashboard_version` | Until deleted | Delete in the app; with the project |
| Answer feedback and verified answers | `answer_feedback`, `verified_answer`, `metric_request` | While the project exists; the sender's words go with their chat | With the project |
| Drafts, discovered schema and sample values | `deployment_draft`, `semantic_draft` | Until the draft is deleted | Delete the draft; reset the model; with the project |
| Onboarding evidence ledger | `onboarding_entry` | While its draft exists | `data-retention` job, daily, once the draft is gone |
| Published evidence snapshot | `onboarding_ledger_release` | With its release | With the release or project |
| Onboarding runs and proposals | `onboarding_run`, `onboarding_document_proposal` | With the draft | Cascade |
| Query-history observations | `semantic_draft.schema_json.queryHistory` | While the draft exists; cleared on any consent change | Consent change; delete the draft; with the project |
| Releases, bundles, model source files | `deployment_release`, `deployment_bundle`, `deployment_bundle_file` | While the project exists | With the project; orphaned bundles by the `data-retention` job |
| ClickHouse credentials | `encrypted_secret`, `clickhouse_connection` | While the connection exists | Overwritten on change; with the project or organisation; orphans by the `data-retention` job |
| API keys, deploy keys, OIDC client secrets | `gateway_credential`, `deployment_credential`, `embed_oidc_client` | A key stops working when revoked or expired (90 days by default), but its row stays while the project exists. An OIDC client stays until removed | With the project; removing the OIDC client or its JWT issuer |
| Customer tenants | `embed_tenant` | Until removed; a removed tenant's key stays as a tombstone | Admin removal; with the project |
| Tenant MCP sign-ins (grants) | `tenant_mcp_grant`, `tenant_mcp_token` | Until revoked, then 90 days | `data-retention` job |
| Pending sign-ins, sessions, one-time links and codes | see [Sign-in artifacts](#sign-in-artifacts) | Until expiry | `data-retention` job, daily |
| Member accounts and sessions | `user`, `session`, `account`, `member`, `invitation` | While the account exists; expired invitations 30 days | `data-retention` job (sessions, invitations) |
| Usage ledger and chat token counters | `usage_meter_event`, `embed_chat_usage`, `semantic_chat_usage` | 400 days | `data-retention` job |
| AI credit ledger and monthly execution counters | `assistant_credit_event`, `organization_execution_month` | Not deleted | No job deletes them |
| Audit log | `audit_event` | 400 days by default ([custom](#custom-periods)) | `data-retention` job; with the organisation |
| Agent feedback reports | `agent_feedback`, `agent_feedback_cluster` | 180 days | `agent-feedback-cluster` job, daily |
| Gateway limiter state | `gateway_rate_bucket`, `gateway_daily_quota`, `gateway_concurrency` | Rate buckets idle for an hour and daily quotas older than yesterday are removed. Concurrency rows stay; an expired lease is dropped when its row is next written | Swept by the gateway every 500 admitted requests, so a quiet instance keeps them longer |

## Custom periods

Owners and Admins (`organization:manage`) of an organisation whose plan
includes custom data retention set these under **Settings › Data retention**.
Each organisation on an instance has its own, for all of its projects.

| Period | Default | Range | Covers |
| --- | --- | --- | --- |
| Request logs | 7 days | 1 to 365 days | `gateway_request_log`, `assistant_request_log` |
| Chats | 90 days after last use | 1 to 730 days | `assistant_thread`, `embed_thread` and what cascades from them |
| Audit log | 400 days | 90 to 3,650 days | `audit_event` |

- **A shorter period permanently deletes data** the next time the job runs:
  request logs within the hour, chats and the audit log within a day. The app
  names what will go and asks first; the API route refuses a shorter period
  that wasn't confirmed. Request logs and chats past the new period are hidden
  at once.
- **A longer period only keeps what is still there.** It brings nothing back.
- **Every change is in the audit log**, with the old and new periods, who made
  it and when. The audit log can't be kept for less than 90 days.
- **Disk.** Request logs grow with traffic: one row per request, with its
  query. Check a week's size (`pg_total_relation_size('gateway_request_log')`)
  before you keep a year of them.
- **When a licence ends** and its 14 days of grace are over, the saved periods
  keep applying, so nothing is deleted early. They can't be changed any more,
  except back to the default.
- **Where it is stored.** `organization_retention`, one row per organisation
  that has set something. The jobs and the app read the same rule
  (`apps/web/scripts/retention-periods.mjs`): no row, or a value outside the
  range, means the default. A job that can't read the table fails and deletes
  nothing.

## Data classes

Who can see: _Developer_ is Better Auth's `member` role, _Admin_ includes the
Owner. An _Analyst_ uses Production's chat and dashboards and sees none of the
logs, usage or settings below. Anyone with access to the instance's Postgres
can read everything stored here; that is your access to control, not a
product feature.

### Request logs

- **Contains.** One row per logged REST or MCP call: request and trace IDs,
  project, draft (for a draft's staging URL), dataset, release, method and
  path, status, duration, response size and row count, cache status, outcome
  and failure code, the credential or member session that acted, the tenant
  key, the end user's pseudonym (never the subject itself) and the validated
  semantic query (`request_body`).
- **The query is stored with its filter values.** `request_body` holds the
  caller's dataset, dimensions, measures, filters and limits exactly as
  validated. A filter on an email address is stored with the address, for
  as long as the row. A body that fails semantic validation is not
  stored. Response bodies, headers and URL query strings are never stored. See
  [request-log retention](./request-log-retention.md).
- **Why.** The Logs page, per-tenant activity, and debugging callers'
  failures.
- **Retention.** 7 days, or the organisation's [own period](#custom-periods).
- **Deletion.** The `request-log-retention` job, hourly; with the project.
- **Who can see.** Developers and Admins; request bodies need `logs:view-bodies`
  (Developers and Admins). End users' labels only with `embed:manage`.

### Assistant request logs

- **Contains.** One row per app chat or embedded chat turn: request ID,
  project, surface, draft and thread IDs, the member who asked or, for an end
  user, the credential and the pseudonym (never the subject), the tenant key,
  the model, token counts, tool names and outcomes with the data request IDs
  they made, the outcome and a fixed error code, and timings. Never the prompt,
  the reply, tool inputs or results: there is no column for them.
- **Why.** The Logs page's App chat and Embedded chat sources: what a turn
  did, what it cost in tokens, and which data requests it made.
- **Retention.** With request logs: 7 days, or the organisation's own period.
- **Deletion.** The `request-log-retention` job, hourly, in the same run as
  `gateway_request_log`; with the project or organisation.
- **Who can see.** Developers and Admins (`workspace:view`).

### The app's assistant chats

- **Contains.** What the member typed (recognised credentials replaced, see
  [Redaction](#redaction-before-storage-and-before-the-model)), the model's
  replies and thinking, tool calls and their results: the draft model,
  proposed changes, query results (at most 50 rows and 8 KiB per query),
  dashboards, and the turns the member sees.
- **Why.** Chat history and continuing a conversation (decision 0014 §5).
- **Retention.** 90 days after last use (decision 0014 §5), or the
  organisation's [own period](#custom-periods). A draft chat goes with its
  draft. A member keeps at most 200 Published chats per project; past that the
  least recently used unpinned ones are deleted. Removing a member from the
  organisation does not delete their chats; they expire on the same clock.
- **Deletion.** The `thread-retention` job, daily; delete in the UI (at once);
  with the draft or project. A chat past its period is hidden from its member
  even before the job removes it.
- **Who can see.** Only the member who had it. A member can choose to send an
  answer to the team; see
  [Answer feedback](#answer-feedback-and-verified-answers).

### Embedded chat threads

- **Contains.** What the end user typed (recognised credentials replaced), the
  model's replies, tool calls and query results (at most 50 rows and 8 KiB per
  query), and the thread's title. Keyed by project, tenant key and your
  subject for the end user, stored as you sent it (`owner_subject`).
- **Why.** Server-held threads, so the browser never sends a transcript
  (decision 0015 §9).
- **Retention.** 90 days after last use (decision 0015 §9), or the
  organisation's [own period](#custom-periods). A thread the end user deletes is
  hidden at once and removed by the first daily run after 24 hours have passed.
  Removing the tenant removes its threads at once.
- **Deletion.** The `thread-retention` job, daily; tenant removal; with the
  project.
- **Who can see.** The transcript: only the end user. Members see each turn's
  [assistant request log](#assistant-request-logs) row, which has no content.
  Admins (`embed:manage`) see, on the customer's page in Settings, each end
  user's subject and how many chats, dashboards and messages they have. An end
  user who reports a problem with an answer sends their words, the question
  and the answer's title to the project's Inbox.
- **Daily message counters** (`embed_message_usage`: project, tenant, subject,
  day, count) are kept 90 days, then deleted by the same job. The chat
  period doesn't change this.

### Chat turn records

- **Contains.** One record per chat turn (`chat_turn_record`) and its ordered
  events (`chat_turn_event`): what was typed, the release and prompt block
  hashes the turn ran with, tool calls with their inputs, query attempts and
  result metadata (not result rows), the answer and its outcome. Strings are
  cut to 4,000 characters and pass the credential redaction before they are
  written.
- **Why.** The trace behind an answer, and corrections.
- **Retention.** With the thread: a record never outlives it.
- **Deletion.** Foreign-key cascade from `assistant_thread` or `embed_thread`.
- **Who can see.** For an app chat, only the member whose chat it is.

### Answer feedback and verified answers

- **Contains.** `answer_feedback`: a thumb, flag or correction on an answer,
  with the sender's words, a summary (the question, the answer's title and
  dataset), and for a correction sent to the team a copy of the answer's
  trace. `verified_answer`: a question and the query that answers it, settled
  by a person. `metric_request`: a metric a member asked the team for.
- **Retention.** While the project exists; no job deletes these rows. When an
  app chat is deleted, by its member, by the 200-chat limit or by the
  `thread-retention` job, its feedback keeps its number, status and answer
  title and loses the member's words, their question and the trace. When an
  embedded thread is deleted, the end user's words are blanked, but the
  question in the summary (up to 500 characters of what they typed) and the
  tenant key stay with the feedback row until the project is deleted.
- **Who can see.** Developers and Admins, in the Inbox, for feedback its
  sender chose to send to the team.

### Embedded analyses

- **Contains.** An end user's saved analysis documents and their revisions:
  titles and semantic queries, no result rows. Keyed by project, tenant key
  and your subject for the end user.
- **Retention.** Until the end user deletes it (decision 0015 §9). There is no
  inactivity limit. Removing the tenant removes them.
- **Who can see.** The owner, and the owner's tenant when shared.

### Drafts, discovered schema and sample values

- **Contains.** The working semantic model, the discovered schema (tables,
  columns, types, comments, sorting keys), sampled column statistics with **at
  most three example values per column, each cut to 40 characters**, the
  business profile, and onboarding answers and decisions.
- **Why.** Authoring the model; examples help the member and the assistant name
  things.
- **Retention.** Until the draft is deleted, the model is reset or the project
  is deleted. An archived draft is kept, with no limit.
- **Who can see.** Developers and Admins.
- **Redaction.** The [sample policy](./assistant-sample-policy.md) decides
  which columns' example values the model may see. Examples are stored for
  you regardless of the policy.

### Onboarding evidence ledger

- **Contains.** Facts, decisions and checks about the model: claims, confidence,
  caveats, fingerprints (hashes) and, for measure checks, the proof query and its
  aggregate result.
- **Retention.** While its draft exists. Deleting a chat never prunes it.
  Publishing freezes the applicable entries with the release
  (`onboarding_ledger_release`), kept with the release.
- **Deletion.** With the project or a model reset; once the draft is deleted,
  the daily `data-retention` job removes the orphaned entries, which nothing
  reads again.

### Query-history observations (`system.query_log`)

- **Contains.** Only privacy-filtered query **shapes**: literals replaced by `?`,
  comments and aliases removed, queries that match a personal-data detector
  dropped, plus counts, join keys, aggregate calls and filter shapes. No raw
  query text, literal values, exception text or account names is stored. At most
  250 queries from the last 30 days are read per inspection. See
  [query history](./onboarding-query-history.md).
- **Retention.** On the draft, until the next inspection replaces it, any
  consent or service-account change clears it, or the draft is deleted.
- **Who can see.** Developers and Admins. Draft chat receives the structured
  observations; Published chat receives none.

### Releases, bundles and model source files

- **Contains.** The published contract, the bundle manifest and, for code
  projects, the uploaded source files of the semantic model; release envelopes.
- **Retention.** While the project exists. A model reset removes them.
- **Deletion.** Bundles have no project key, so deleting a project or
  organisation leaves them behind. The `data-retention` job deletes any bundle
  that no release or operation references, a day after it was written; its
  files cascade.

### ClickHouse credentials

- **Contains.** Host, database, username and the password. The password is
  encrypted to the executor's public key (`HYPEQUERY_SEALING_PUBLIC_KEY`), so
  the web service stores it but cannot read it back; only the executor, which
  holds `HYPEQUERY_SEALING_PRIVATE_KEYS`, can. See
  [key rotation](./self-hosting/upgrades-and-backups.md#rotate-keys).
- **Retention.** While the connection exists; a change overwrites it.
- **Deletion.** With the project (connection) or organisation (secret). A
  credential no connection references is deleted by the `data-retention` job a
  day after its last write.
- **Who can see.** Nobody reads it back in the app. Never sent to the model.

### Customer tenants, permission sets and sign-ins

- **Tenants** (`embed_tenant`: key, display name and an optional context note)
  stay until an Admin removes them. A removed tenant stays as a disabled
  tombstone (key and name, the note cleared) so a later token can't register
  it again.
- **Removing a tenant** ends its MCP sign-ins (revoked, audited) and **deletes
  its end users' threads, message counters and analyses** at once.
- **Tenant MCP grants** hold the end user's subject and the email or name from
  their ID token, and an encrypted upstream refresh token. Revoking clears the
  refresh token at once; the grant row is deleted 90 days after revocation.

### Sign-in artifacts

Deleted by the `data-retention` job once expired, since nothing reads them
after expiry: MCP sessions, connection links, CLI authorization requests and
codes, the dormant OAuth server's requests and codes, pending tenant MCP
sign-ins and tokens, Better Auth sessions, verification values and client
assertions (a day's grace, since Better Auth's timestamps have no zone).
Expired invitations, which name the invitee's email, go 30 days after expiry.

API keys and deploy keys are stored only as hashes, with a label and a short
prefix. They expire 90 days after creation unless created with another
expiry (a JWT issuer's or signing key's app-kept credential has no usable
token and does not expire). A revoked or expired key's row is not deleted: it
stays until the project is deleted.

### Usage ledger, chat token counters and audit log

- **Usage ledger** (`usage_meter_event`): one row per successful dataset or
  event query that was not served from cache, with organisation, project,
  transport, time, tenant key and the end user's pseudonym (SHA-256 over
  project, tenant and subject), never the subject or query contents. See [usage metering](./usage-metering.md).
  **Token counters** (`embed_chat_usage`): messages and tokens per day and
  tenant, no end user. `semantic_chat_usage` is no longer written; any rows
  age out.
- **AI credit ledger** (`assistant_credit_event`) and **monthly execution
  counters** (`organization_execution_month`): token counts and cost per model
  response, and executions per organisation and month. No prompt, reply,
  member or end user. No job deletes them.
- **Audit log** (`audit_event`): publishes, rollbacks, member, role, invitation,
  key, connection, customer-access, sign-in and retention changes; no key
  material or query contents. Every instance records it. Reading it in the app
  needs a self-hosted licence (`HYPEQUERY_EE_LICENSE_KEY`) and `audit:read`
  (Admins).
- **Why.** The Usage page and per-tenant limits; security history for Admins.
- **Retention.** 400 days, a year and the month it is compared with. The audit
  log can have the organisation's [own period](#custom-periods); usage can't
  (`HISTORY_RETENTION_DAYS`). Usage rows have no foreign key, so they outlive a
  deleted project or organisation for 400 days; the audit log goes with its
  organisation.
- **Who can see.** Usage: Developers and Admins. Audit log: Admins.

### Agent feedback reports

A report an agent or a member files about hypequery itself ("report a
problem"): a summary and optional details, the tool and error code, the
surface, and who filed it (a member's user ID, a credential, or for one of
your end users the tenant key and pseudonym). Text passes a secret redaction
before it is stored. Reports stay in your database (`agent_feedback`); a
self-hosted instance does not send them to hypequery. The daily
`agent-feedback-cluster` job groups them and deletes reports older than 180
days.

### Operational telemetry

Traces and metrics are exported only when you set an OTLP endpoint
(`OTEL_EXPORTER_OTLP_ENDPOINT` or the per-signal variants). They carry request
IDs, routes and timings; URLs are reduced to paths and peer hosts removed
before export (`RedactingSpanProcessor`). Retention is your collector's.

## What leaves the machine

Everything above stays in your Postgres. An instance sends data to the places
below. Each is something you configure, except telemetry and the update check, which
are on until you turn them off.

| Destination | When | What |
| --- | --- | --- |
| Your ClickHouse | Once a project is connected | The queries the app runs for callers, chat and onboarding checks |
| The model provider (Anthropic, or the gateway in `ANTHROPIC_BASE_URL`) | Only when `ANTHROPIC_API_KEY` is set | Question text, schema and query results; see [below](#what-the-model-provider-receives) |
| `hypequery.com` | Every 12 hours, unless `TELEMETRY_ENABLED=false` (which an instance with a licence key ignores, unless the licence allows it) | Bucketed usage counts, the release, a random instance ID and which settings are on. No names, hosts, emails or query text. We keep it in PostHog, in the United States. The full payload is in [telemetry](./self-hosting/telemetry.md) |
| `api.github.com` | Once a day, unless `UPDATE_CHECK_ENABLED=false` | A request for this repository's public release tags, to show Admins a [new release](./self-hosting/upgrades-and-backups.md#hearing-about-new-releases). Nothing about the instance |
| Your mail server or Resend | When `SMTP_CONNECTION_URL` or `AUTH_RESEND_KEY` is set | The emails the app sends (sign-in links, address verification, password reset, invitations), so recipients' addresses |
| Your sign-in providers | When configured | The usual OAuth or OpenID Connect exchange for a member, or for an end user signing in to MCP |
| Your OpenTelemetry collector | When an OTLP endpoint is set | Traces and metrics, as above |
| PostHog | Only when `POSTHOG_PROJECT_TOKEN` and `POSTHOG_HOST` are set (server), or the web image was built with `NEXT_PUBLIC_POSTHOG_PROJECT_TOKEN` (browser). Neither is set unless you set it; the published images are built without the browser token | Server: onboarding step events under the organisation ID, with no user identity |

## What the model provider receives

The assistant calls the Messages API with your own key (`ANTHROPIC_API_KEY`),
at Anthropic or at the gateway you set in `ANTHROPIC_BASE_URL`. Without a key
no chat or drafting request is made and nothing below is sent. Per request it
sends:

| Surface | Sent |
| --- | --- |
| The app's draft chat | System prompt; schema metadata (names, types, comments) fenced as untrusted; sampled statistics with **only the example values the sample policy allows**; query-history observations; business profile; the conversation including tool results (draft model, check results, at most 50 rows and 8 KiB per query) |
| The app's Published chat | The live model and its business context; Published evidence; the conversation including query results (same limits); no query history |
| Embedded chat, and the `ask` tool on a tenant's MCP | The catalog the end user's permission set allows (field names and descriptions); your customer context notes for all customers and for that tenant; the conversation including query results (same limits) |

Never sent: the app's credentials, ClickHouse credentials, sample values the
policy withholds, or raw `system.query_log` text.

Query results are the answer to the question asked, so they are sent as they
are: if a query returns personal data, up to 50 rows of it reach the provider
and are stored in the thread.

How long the provider keeps what it receives is governed by your agreement
with it, not by this instance. Changing the sample policy or turning query
history off affects only later requests; it cannot recall what was already
sent.

## Redaction before storage and before the model

| What | Where | Rule |
| --- | --- | --- |
| Credentials pasted into chat | The app's and embedded chat messages, thread titles, feedback notes | `apps/web/src/lib/privacy/redact-secrets.ts`: hypequery keys (`hq…_`), JWTs, provider API keys (`sk-`, `ghp_`, `xox…-`, `AIza…`), AWS access key IDs, PEM private keys, URL passwords, and `password`/`secret`/`api_key`/`access_token` assignments become `[redacted <kind>]` before the turn is stored or sent. By format, so not exhaustive |
| Example values | Provider prompt | Sample policy |
| Query history | Before storage | Literal-free shapes only; personal-data matches dropped |
| Request bodies | Before storage | Stored only after semantic validation, with filter values; unvalidated bodies are discarded |
| End-user subjects | Request logs, usage ledger | Pseudonym only |
| Telemetry traces | Before export | Paths only, no hosts or query strings |
| Query results | Provider prompt and thread | Not redacted: bounded to 50 rows and 8 KiB per query |

## When something is deleted

| Event | What happens |
| --- | --- |
| A member deletes an app chat | Deleted at once, with its turn records |
| An end user deletes a thread | Hidden at once; removed by the daily job once a day has passed |
| A draft is deleted | Its draft chats, semantic draft (schema, examples, query history), runs and proposals cascade; its evidence ledger goes in the next daily run. Releases it published stay with the project |
| The model is reset | Drafts, evidence, releases, activations and unshared bundles go; the connection and credentials stay |
| A tenant is removed | MCP sign-ins revoked; end users' threads, counters and analyses deleted; request logs age out on their own period; usage stays 400 days as pseudonymous counts; questions in feedback its end users sent stay with the project |
| A project row is deleted | Everything with its project ID cascades (connection, drafts, chats, threads, analyses, dashboards, feedback, keys, tenants, logs, releases); bundles and the ClickHouse credential go in the next daily run; usage stays 400 days. The app has no feature that deletes a single project: it happens with its organisation |
| An organisation is deleted (Better Auth's organisation API) | Its projects, as above, plus members, invitations, credentials, audit log and limits cascade; the usage ledger and token counters stay 400 days, then go; the AI credit ledger and monthly execution counters stay |
| A member is removed from or leaves an organisation | Their own tokens and grants for it are revoked. Their account, chats and what they made stay |

The app has no account deletion. A `user` row that created keys, drafts or
releases cannot be deleted from the database while those rows exist, because
they reference it without a cascade.

Backups you take ([back up](./self-hosting/upgrades-and-backups.md#back-up))
keep deleted rows for as long as you keep the backup.

## Retention jobs

The web service runs these itself, on its own database connection
(`DATABASE_URL`), from a scheduler that starts with a production server
(`apps/web/src/lib/self-hosted/scheduler.ts`,
`apps/web/src/lib/self-hosted/jobs.ts`). No cron, workflow or extra database
role is needed.

| Job | Code | Runs | Deletes |
| --- | --- | --- | --- |
| `request-log-retention` | `apps/web/scripts/cleanup-request-logs.mjs` | hourly | Request logs and assistant request logs past their organisation's period |
| `thread-retention` | `apps/web/scripts/cleanup-embed-threads.mjs` | daily | Chats and threads unused for their organisation's period, threads an end user deleted a day ago, message counters past 90 days |
| `data-retention` | `apps/web/scripts/cleanup-retention.mjs` | daily | Everything in `RETENTION_RULES`: expired sign-in artifacts, revoked grants, orphans, usage history past 400 days, and audit events past their organisation's period |
| `agent-feedback-cluster` | `apps/web/src/lib/agent-feedback/jobs.ts` | daily | Agent feedback reports past 180 days |

Each deletes in bounded batches and is safe to rerun. A job's period counts
from the end of its last run, so there is no fixed time of day. A job that
fails is tried again within the hour and named in the web service's log; the
`scheduled_job` table holds each job's `last_finished_at` and `last_error`.
With several web replicas each job still runs once.

The scheduler does not start in a development server. There, or for a one-off
run, the first three are also standalone scripts. Each needs a checkout of
this repository with dependencies installed and its own connection string:

| Script | Command | Connection string |
| --- | --- | --- |
| `cleanup-request-logs.mjs` | `pnpm --filter @hypequery-app/web request-logs:cleanup` | `REQUEST_LOG_RETENTION_DATABASE_URL` |
| `cleanup-embed-threads.mjs` | `pnpm --filter @hypequery-app/web embed-threads:cleanup` | `EMBED_THREAD_RETENTION_DATABASE_URL` |
| `cleanup-retention.mjs` | `pnpm --filter @hypequery-app/web retention:cleanup` | `DATA_RETENTION_DATABASE_URL` |

Each prints one line of counts, never row contents.

## What you can configure

- **Three retention periods, with an enterprise licence.** Request logs, chats
  and the audit log: see [Custom periods](#custom-periods). Usage history,
  message counters, agent feedback and the grace periods are constants
  (`HISTORY_RETENTION_DAYS`, `MESSAGE_USAGE_RETENTION_DAYS`,
  `REVOKED_TENANT_GRANT_RETENTION_DAYS`, `EXPIRED_INVITATION_RETENTION_DAYS`,
  `FEEDBACK_RETENTION_DAYS`), with no environment variable or setting.
- **Whether anything reaches a model provider.** Leave `ANTHROPIC_API_KEY`
  unset and the assistant is off; everything else works. `ANTHROPIC_BASE_URL`
  sends requests through your own gateway.
- **What the model sees of your data.** The
  [sample policy](./assistant-sample-policy.md) and the
  [query-history setting](./onboarding-query-history.md), per project.
- **Telemetry.** `TELEMETRY_ENABLED=false`, except with a licence key that doesn't allow it.
- **The update check.** `UPDATE_CHECK_ENABLED=false`.
- **Who sees request bodies and end users.** By role: `logs:view-bodies`
  (Developers and Admins) and `embed:manage` (Admins).
- **Your own notices.** `HYPEQUERY_PRIVACY_POLICY_URL` and
  `HYPEQUERY_TERMS_URL` are linked from the sign-in and consent pages.

All settings are in the [configuration reference](./self-hosting/configuration.md).
