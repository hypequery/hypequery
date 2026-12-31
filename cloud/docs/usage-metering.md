# Usage metering

How the app counts queries and assistant use. On a self-hosted instance these
numbers feed the Usage page and the limits you set per customer. The instance's
plan has no allowances, so none of them stops a query.

## Queries

`usage_meter_event` holds one row for each dataset query that succeeded over
REST or MCP and wasn't served from cache. Failed, refused, cancelled and
timed-out queries, and MCP discovery calls, aren't counted.

- The row is written before the result is returned. If it can't be confirmed
  after two attempts, the caller gets `503 HQ_CLOUD_METERING_UNAVAILABLE` with
  `Retry-After: 1`, or a retryable MCP error, and the result is withheld.
- The request ID is the primary key, so a retried write is counted once. A
  caller's own retry is a new request and a new row.
- It holds request and trace IDs, the organisation and project, REST or MCP, the
  time, the tenant and a pseudonym for the end user. It holds no query, result,
  credential or member.
- Organisation and project IDs have no foreign keys, so usage outlives what it
  names. Rows are kept 400 days ([data retention](./data-retention.md)).

It is separate from request logs, which are best effort and kept for seven days
by default ([request-log retention](./request-log-retention.md)).

### Tenant and end user

`tenant_key` is the tenant the query was scoped to. It is empty for a member's
own query and for an API key with no tenant.

`subject_hash` stands for the end user:
`sha256("hypequery:usage-subject:v1\0" + project + "\0" + tenant + "\0" + subject)`
(`apps/web/src/lib/usage-metering/subject.ts`). Your subject for a user is often
their email, so it isn't stored here. The hash has no key: someone who can read
this table and guesses a subject can confirm the guess. Request logs use the
same hash.

The same tenant key in two projects is two tenants. A **connected tenant** in a
month (UTC) is one with at least one counted query, or an MCP sign-in active at
some point in it.

## Embedded chat

`embed_chat_usage` holds one row per tenant per day (UTC): messages, tokens, and
weighted tokens, where a cache read counts as a tenth. It names no end user.

A tenant's weighted tokens this month are checked before each message against
the allowance in Settings › Customer access › Per-customer limits (10,000,000
unless you change it). A turn that reaches it stops after its current step, so
usage can pass the limit slightly. Messages are also limited per end user and
per tenant each day, by the permission set.

A refusal is `429 HQ_CLOUD_EMBED_USAGE_LIMIT`, with `error.limit` set to
`user-messages`, `tenant-messages` or `tenant-tokens`.

## AI credit

`assistant_credit_event` records what each model response cost, in millionths of
a dollar, for the app's chat and embedded chat. It is keyed by the provider's
message ID and holds the model, token counts and cost, with no prompt, reply or
person. Prices are in `apps/web/src/lib/billing/model-prices.ts`, with the date
they were read. A model missing from that list is priced at the highest rate
and marked `estimated`.

Only models in that list can be chosen as `ANTHROPIC_ASSISTANT_MODEL`.

## Plan allowances

This part applies only where plans are sold. The plans are in
`apps/web/src/lib/billing/plan-catalog.ts`, and a self-hosted instance's has no
limits.

- A trial counts everything the organisation ever used, and also ends on a
  date. A paid plan counts the calendar month (UTC).
- A paid plan's monthly executions are soft: past them the gateway keeps
  serving, counts overage and warns, and refuses only at the plan's
  `monthlyExecutionCap`. A trial's executions, and every plan's AI credit,
  projects and seats, are hard limits.
- `organization_execution_month` keeps a paid plan's monthly count, updated in
  the statement that writes the query's row. `usage_meter_event` stays the
  source of truth.
- Each web instance caches the count for up to a minute, so a limit can be
  passed by what other instances admit in that time. If the count can't be read
  the query is admitted.

Every plan refusal is `402`, because waiting a few seconds never helps, and
the message says what to do.

| Code | When |
| --- | --- |
| `HQ_CLOUD_PLAN_EXECUTIONS_EXHAUSTED` | A trial's executions are used up |
| `HQ_CLOUD_PLAN_EXECUTION_CAP_REACHED` | A paid plan reached its monthly cap |
| `HQ_CLOUD_PLAN_AI_CREDIT_EXHAUSTED` | The plan's AI credit is used up |
| `HQ_CLOUD_PLAN_PROJECT_LIMIT` | Creating one project too many |
| `HQ_CLOUD_PLAN_SEAT_LIMIT` | Inviting or adding one member too many |
| `HQ_CLOUD_PLAN_TRIAL_ENDED` | The trial's days are over |

End users of an embed never see these: they are told the assistant isn't
available.
