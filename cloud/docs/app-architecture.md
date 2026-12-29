# The app: how it fits together

What runs where, what stores what, how secrets are handled, and where code
lives in `apps/web`.

To run it, start with [self-hosting](./self-hosting/README.md).

---

## 1. The shape, in one paragraph

hypequery is a Next.js app (`apps/web`), a Postgres database, and a separate
query service (`apps/executor`). The web app is everything a person or an
agent talks to. The executor is the only process that plans a dataset query or
opens a connection to ClickHouse, and it runs declarative datasets only: it
never loads customer code. Nothing else is required. There is no Redis, no
message broker and no object store; ClickHouse is the one you already have.

---

## 2. The two tenancies

Get this right and most of the rest follows. Confuse them and every
authorization question becomes ambiguous.

| | Control plane | Data plane |
|---|---|---|
| Whose multi-tenancy | **The instance's** | **Each project's** |
| What it separates | One organisation from another | One of a project's customers from another |
| Where it lives | Postgres: `organization` and everything hanging off it | A tenant key in a request, used inside ClickHouse |
| Set by | Sign-in | The credential or token on each request |

The data-plane tenant is never taken from a request body. It comes from what
the caller proved: an API key bound to a tenant, an embed token your backend
signed, or a customer's own sign-in. The executor adds the tenant predicate to
the query it plans, so a caller cannot ask for another customer's rows by
changing a filter. [`tenant-authority.md`](./tenant-authority.md) has the
details.

---

## 3. What runs where

```mermaid
flowchart TD
  U["Browser · CLI · agent"] --> P["Proxy (Caddy)<br/>TLS for both origins"]
  P --> W["apps/web<br/>Next.js"]
  W --> N[("Postgres<br/>control plane")]
  W -->|"private network, bearer token"| X["apps/executor"]
  X --> N
  X --> CH[("Your ClickHouse")]
  W -.->|"optional"| AI["Anthropic API<br/>assistant"]
  W -.->|"optional"| M["SMTP or Resend<br/>email"]
```

| Service | What it does | Reachable from |
|---|---|---|
| `web` | UI, the `/v1` API, the gateway (REST and MCP), sign-in, the scheduler | The proxy |
| `executor` | Plans dataset queries, holds ClickHouse connection pools, enforces query limits | `web` only |
| `postgres` | Everything the instance stores | `web` and `executor` only |
| `caddy` | TLS: a certificate for the app's host, and one per project host the first time it is visited | The network |

[`deploy/compose`](../deploy/compose) is this, as one Compose file. It uses
two networks: the proxy shares `edge` with `web`, and Postgres and the
executor are on `backend`, which the proxy is not on.

**`apps/web`** migrates the database when it starts and refuses to serve until
that has worked, so an upgrade is "pull the new image and restart".

**`apps/executor`** is a long-lived Node HTTP service. Its request envelope
accepts dataset operations only. It reads Postgres through a role that can
only `SELECT` the tables it needs (`packages/execution-contract`,
`EXECUTOR_TABLES`). It owns admission control, per-query ClickHouse limits,
cancellation and a bounded drain on shutdown.

**Scheduled work** (the retention clean-ups and similar) runs inside `web`. Each job is
a row in `scheduled_job` that a replica leases before running it, so a job
runs once however many replicas are up
(`apps/web/src/lib/self-hosted/scheduler.ts`).

---

## 4. Postgres, and what is in it

One database, Drizzle for schema and migrations. What it holds, in rough
dependency order:

| Group | Tables | What for |
|---|---|---|
| Identity | `user`, `session`, `account`, `organization`, `member` | Better Auth: passwords, magic links, sign-in providers, organisations |
| Projects | `project` | Each project's connection, keys, releases and drafts |
| Deployments | `deployment_release`, `deployment_bundle`, `deployment_operation`, activation history | Immutable releases and which one is live |
| Credentials | `gateway_credential`, `deployment_credential`, `cli_authorization_*` | Scoped tokens for the gateway, the CLI and deploys |
| Connections | ClickHouse connection rows | Sealed database credentials |
| Limits | `gateway_rate_bucket`, `gateway_concurrency`, `gateway_daily_quota` | The shared rate limiter's state |
| Logs | `gateway_request_log`, audit events | Each request's caller, outcome, timing and validated query, kept for a set period ([request-log-retention.md](./request-log-retention.md)) |

Two properties worth noting. **Releases are immutable and content-addressed**,
so a row is never updated to mean something different. And **activation is a
pointer**, so rollback moves a pointer rather than rewriting history, and mints
a new revision so the rolled-back state is never confused with the state before
it.

---

## 5. Secrets

A saved ClickHouse credential is the most dangerous thing an instance holds.
The web app can write one and can never read it back.

```mermaid
sequenceDiagram
    participant W as apps/web
    participant N as Postgres
    participant X as apps/executor

    W->>W: seal the credential with the public key
    W->>N: store the sealed credential
    X->>N: read it when a query needs it
    X->>X: open it with the private key
```

`setup.sh` generates an X25519 key pair. The public half
(`HYPEQUERY_SEALING_PUBLIC_KEY`) goes to `web`; the private half
(`HYPEQUERY_SEALING_PRIVATE_KEYS`) goes to `executor` only, and `web` refuses
to start if it is given it. Someone who takes over the web process, or reads
the database, gets ciphertext.

The web app's own secrets (OAuth client secrets, signing keys it manages) are
encrypted with `HYPEQUERY_WEB_SECRETS_KEYS`, which holds versioned keys so one
can be rotated without downtime. A hosted deployment can use a cloud KMS in
place of both (`packages/execution-contract/src/kms.ts`, `gcp-kms.ts`).

The executor authenticates `web` with its own bearer token, unrelated to any
customer credential. Its operational logs carry only identifiers the app
owns, closed categories, counts and durations
(`apps/executor/src/operational-logs.ts`). The [threat model](./threat-model.md) lists what
each boundary does and does not protect.

---

## 6. The API surface

Three callers, three surfaces:

| Caller | Surface | Authenticated by |
|---|---|---|
| Your team, in a browser | The app, on the app's host | A session cookie, same-origin only |
| Your team's tools (CLI, CI, agents) | `/v1` on the app's host | A management token or OAuth grant |
| Your customers' browsers and agents | REST and MCP on `{project}.{customer domain}` | An API key, an embed token or a customer sign-in |

The app's host and the customer domain are separate origins on purpose: a page
served to a customer can never read a team member's session
([`proxy-and-dns.md`](./self-hosting/proxy-and-dns.md)).

**`/v1` is generated, not hand-written.** Every operation is defined once in
`apps/web/src/lib/operations` with a zod input and output. The registry mounts
its `/v1` route, publishes it as an MCP tool for the member connector, and
emits `specs/cloud-api/operations-v1.json`, which the CLI's typed client is
generated from. The app's own pages still call hand-written `/api` routes;
`scripts/check-operation-parity.mjs` tracks which of those an operation
already covers.

The gateway's own paths:

| Route | Purpose |
|---|---|
| `/api/gateway/{project}/registry` | What endpoints exist, their schemas, whether they are executable |
| `/api/gateway/{project}/meta` | Runtime status: active release, ClickHouse connectivity |
| `/api/gateway/{project}/execute/…` | Query a published dataset |
| `/api/gateway/{project}/mcp` | The MCP endpoint |
| `/.well-known/oauth-protected-resource/…` | RFC 9728 metadata for MCP clients |
| `/v1/deployments/submissions` | Intake: a deploy uploads its bundle here |
| `/api/deployments/*` | Activation, status and published versions, for the app's own pages |
| `/api/cli/*` | CLI sign-in and token exchange |

`{project}` is the project's globally unique protocol name; a draft is served
at `/api/gateway/{project}/draft/{draftId}/…`. On the customer domain the
gateway resolves the whole Host value to one project before it calls the same
handlers. A project's endpoint slug is allocated once and stays unchanged when
names are edited.

### Gateway execution limits

Every dataset query must fit, all at once, the limits of its caller (a
credential or a user in one project), its project and its
organisation. The limiter is shared by every gateway instance: its
state lives in Postgres (`gateway_rate_bucket`, `gateway_concurrency`), and
each check is one atomic statement. Rates are a sustained rate with a burst;
concurrency is held as leases that expire after 45 seconds, so a gateway
instance that dies mid-request can't hold capacity. A refused request gives
back whatever it had taken. REST `execute` and MCP `query_dataset` share the
same buckets; MCP discovery and the registry do not spend from them. Over the limit, REST answers
`429 HQ_CLOUD_GATEWAY_RATE_LIMITED` with `Retry-After`. MCP returns a
retryable tool error with the same code and a `retryAfterSeconds` field.
When the refusal is for want of a free concurrency slot (after up to 10 s of
waiting for one), the REST error also carries `busy: true`. Dashboard tiles,
in the app and embedded, wait and ask again on that (up to 3 more times, at most
5 s apart); a rate or quota refusal has no `busy` and shows at once.

| Variable | Scope | Production default | Local default |
|---|---|---|---|
| `HYPEQUERY_GATEWAY_MAX_REQUESTS_PER_WINDOW` / `_RATE_WINDOW_MS` | Caller rate | 600 / 60000 | 30 / 60000 |
| `HYPEQUERY_GATEWAY_IDENTITY_BURST` | Caller burst | 60 | 10 |
| `HYPEQUERY_GATEWAY_MAX_CONCURRENT_PER_IDENTITY` | Caller concurrency | 8 | 2 |
| `HYPEQUERY_GATEWAY_PROJECT_REQUESTS_PER_MINUTE` / `_BURST` | Project rate | 1200 / 120 | 60 / 20 |
| `HYPEQUERY_GATEWAY_ORGANIZATION_REQUESTS_PER_MINUTE` / `_BURST` | Organisation rate | 3000 / 300 | 120 / 40 |
| `HYPEQUERY_GATEWAY_ORGANIZATION_MAX_CONCURRENT` | Organisation concurrency | 64 | 16 |
| `HYPEQUERY_GATEWAY_USER_REQUESTS_PER_MINUTE` / `_BURST` | Per-user MCP rate | 120 / 30 | 30 / 10 |
| `HYPEQUERY_GATEWAY_USER_DAILY_EXECUTIONS` | Per-user MCP quota per UTC day | 5000 | 500 |
| `HYPEQUERY_GATEWAY_TENANT_REQUESTS_PER_MINUTE` / `_BURST` | Per-tenant rate (default) | 300 / 60 | 30 / 10 |
| `HYPEQUERY_GATEWAY_TENANT_DAILY_EXECUTIONS` | Per-tenant quota per UTC day (default) | 20000 | 1000 |
| `HYPEQUERY_GATEWAY_MAX_CONCURRENT` | Fallback only, per instance | 64 | 16 |

Every organisation starts on the same defaults. A row in
`organization_gateway_limit` can override them for one organisation (partial
JSON with `identity`, `project`, `organization`, `user` and `tenant` fields);
invalid JSON is ignored. There is no page for this: overrides are set in the
database. Why these are separate from a plan's allowances is in [decision 0010](./decisions.md#0010-safety-limits-are-not-plan-allowances).

The production defaults are sized so a dashboard on a single credential isn't
refused. Invalid values stop the server at
startup. If Postgres can't be reached, the gateway falls back to a
process-local limiter and logs `gateway_limiter_store_unavailable`: degraded,
never unlimited. The executor's own admission control
is what bounds actual ClickHouse work.

#### Per-user MCP limits

A hosted MCP `query_dataset` made for a signed-in user (through an OAuth grant,
counted against the user who approved it, or an app session) also spends that
user's own allowance, keyed by organisation and user across all of the
organisation's projects: a sustained rate with a burst
(`rate:user:<organization>:<user>`), and a quota of admitted calls per UTC day
held in `gateway_daily_quota` (`quota:user:<organization>:<user>`). These sit on
top of the shared limits above, so the organisation still caps all its users
together. API keys and embed tokens act for no user and never spend them. The
quota counts admissions, including calls that fail on bad input or in the
semantic layer, but gives the admission back when the app itself fails (executor
unreachable or unconfigured, metering unavailable). It is not billing evidence;
`usage_meter_event` stays the billing ledger. During a limiter store outage the
process-local fallback applies its per-caller limits only, with no daily quota.

Over a limit, MCP returns a retryable tool error in the MCP package's error envelope
(`MCP_EXECUTION_FAILED`, category `budget`), because MCP SDK clients refuse any
error result that doesn't match the tool's published output schema. The message
names the limit and how long to wait ("Retry after N seconds."). The request
log keeps the app's code:

| Logged code | When | The message says |
|---|---|---|
| `HQ_CLOUD_USER_RATE_LIMITED` | The user's per-minute rate is spent | Too many queries for this user; wait until the bucket admits again |
| `HQ_CLOUD_USER_DAILY_QUOTA_EXCEEDED` | The user's UTC-day quota is spent | Today's limit is reached and resets at 00:00 UTC |
| `HQ_CLOUD_GATEWAY_RATE_LIMITED` | A shared (caller, project or organisation) limit refused | Too many gateway requests; wait as stated |

When several limits refuse at once, the one with the longest wait names the
error. The defaults live with the other limits in
`apps/web/src/lib/config/shared-gateway-limits.ts`.

#### Per-tenant limits

Every REST `execute` and MCP `query_dataset` scoped to a tenant also spends
that tenant's own allowance, whichever credential, end user or MCP grant makes
it. The tenant is the project and tenant key, the same identity as
`embed_tenant` and `usage_meter_event.tenant_key` (see
[usage metering](usage-metering.md#tenant-and-end-user)): the end-user
token's tenant, the tenant an API key selected or is bound to, the tenant a
member names to test as a customer, or a tenant MCP grant's. Unscoped calls
never spend it. The allowance is a sustained rate with a burst
(`rate:tenant:<project>:<tenant>`) and a quota of admitted executions per
UTC day in `gateway_daily_quota` (`quota:tenant:<project>:<tenant>`). It
sits on top of the caller, project and organisation limits, so one noisy
customer is refused while the project's other customers keep working, and
the project and organisation still cap every tenant together. Project
ids are globally unique, so the same tenant key in another project or
organisation is another tenant.

The defaults (table above, 300 a minute with a burst of 60, and 20,000 a day
in production) are a quarter of the project's rate, so at least four
customers can run flat out at once. An operator can change an organisation's
default with a `tenant` override in `organization_gateway_limit`. Admins set
each project's own values in **Settings › Customer access › Per-customer
limits** (`/api/embed/tenant-limits`, `embed:manage`); they are stored on
`embed_settings` (`tenant_requests_per_minute`, `tenant_daily_executions`, 1 to
1,000,000, null for the default) and replace the organisation's default for
that project, raising or lowering it. A set rate keeps the default burst
unless that exceeds the rate, so 10 a minute never admits 60 at once. Each
change is audited as `customer_access.tenant_limits_changed` with the values
before and after. Gateway instances cache the settings for a minute. The same
section sets each customer's embedded chat tokens a month
(`tenant_chat_tokens_per_month`, 1 to 1,000,000,000, null for 10,000,000),
checked by embedded chat rather than the gateway (see
[usage metering](usage-metering.md#embedded-chat)).

Like the per-user quota, the tenant quota counts admissions and is given back
when the app itself fails the request (on MCP as above; on REST, a 5xx other than
501). A REST request that fails only at metering, after its response is built,
keeps its admission. During a limiter store outage the process-local fallback
has no tenant limits. Embedded chat's own per-tenant message and token limits
are separate.

| Code | When | Retry after |
|---|---|---|
| `HQ_CLOUD_TENANT_RATE_LIMITED` | The tenant's per-minute rate is spent | Until the bucket admits again |
| `HQ_CLOUD_TENANT_DAILY_QUOTA_EXCEEDED` | The tenant's UTC-day quota is spent | Until 00:00 UTC |

REST answers these with `429` and `Retry-After`. MCP returns the same
tool error as the other limits (`MCP_EXECUTION_FAILED`, category `budget`), with
the wait in the message, and the request log keeps the code above. REST names per-tenant refusals too rather than answering every
refusal with `HQ_CLOUD_GATEWAY_RATE_LIMITED`.

#### Plan execution cap

This applies only where plans are sold. A self-hosted instance's plan has no
allowances, so nothing here refuses.

Paid plans' monthly executions are soft (decision 0014 §7): past the
allowance the gateway serves, meters overage and warns; only the plan's
monthly cap refuses. It is the plan's execution allowance
(`lib/limits/execution-allowance.ts`, `overage: "serve"`) that refuses, before
the limiter, for REST `execute` and MCP `query_dataset`, so a refusal spends no
rate, slot or quota. The trial (`beta`) is never soft: it stops at its total
allowance with `HQ_CLOUD_PLAN_EXECUTIONS_EXHAUSTED`. The counter, headers and
notices are in [usage metering](usage-metering.md#plan-allowances).

| Code | When | Lifts |
|---|---|---|
| `HQ_CLOUD_PLAN_EXECUTION_CAP_REACHED` | The organisation's billable executions this UTC month reached its plan's `monthlyExecutionCap` | 00:00 UTC on the 1st, or on an upgrade |

REST answers `402` like every plan refusal, with no `Retry-After` (the message
names the renewal date) and the usual `{ "error": { "code", "message" } }`
body. MCP returns the non-retryable plan tool error (category `budget`)
with the code, and the request log records it.

---

## 7. Releases and upgrades

CI runs format, lint, types, tests and a build on every pull request, and
applies the **complete migration history to a disposable Postgres**, so a
migration is proven before it merges. The architecture rules in section 8 run
in the same lint step.

An instance upgrades by pulling a newer image tag and restarting: `web`
applies pending migrations before it serves, and `executor` waits for it.
[Upgrades, backups and key rotation](./self-hosting/upgrades-and-backups.md)
covers the order and what to back up first.

---

## 8. Where code lives in `apps/web`

`apps/web/src` has four roots: `lib/` (server and shared logic, one folder per
domain), `components/` (React, one folder per feature, primitives in
`components/ui`), `app/` (Next routes and pages) and `db/` (the Drizzle schema
and client).

### Layers

Imports point down this list, never up:

1. **Platform:** `db/`, `lib/db`, `config`, `http`, `secrets`, `telemetry`, `health`,
   `cron`, `analytics`, `text`, `code`, `client`, root helpers (`utils`,
   `id-patterns`, `plain-json`, `canonical-json`).
2. **Identity core and leaves:** `organizations`, `projects`, `audit`, and
   small leaves other domains share (`endpoints`, `limits`, `chat`, `execution`).
3. **Domain stores and services:** `semantic-draft`, `control-plane`,
   `deployments`, `clickhouse`, the credential stores, `members`, customer access,
   `mcp-catalog` (which `semantic-draft`'s publish gate and `mcp` both run), …
4. **Execution:** the gateway's execution core.
5. **Surfaces and handlers:** gateway REST, `customer-gateway`, `mcp`,
   `connector`, `tenant-mcp`, `assistant`, `embed-chat`, the dashboards and
   analyses handlers.
6. **`lib/operations`:** the public API facade.
7. **`app/`:** routes and pages. `components/` sits beside `app/`: it may
   import `lib/` but never `db/` or server-only modules.

Every assistant chat runs on one engine in `lib/chat`: `runChatLoop` takes
its model, system prompt and tools, its tool dispatcher and its surface
profile from the caller, so `lib/chat` imports no surface or domain.
`lib/assistant` is the app's draft and Production chats: their prompts, the tool
registry (`tools.ts`, which also lists the embedded chat's tools) and the app's
tool handlers. `lib/embed-chat` passes its own tools (`EMBED_CHAT_TOOLS`).
`semantic-draft`, `analyses` and `dashboards` provide tools and data and
import neither surface.

### `lib/` folders

| Folder | What it holds |
| --- | --- |
| `activation` | Onboarding steps already done, for the first-run guide |
| `agent-feedback` | Feedback from agents: input, redaction, store, clustering, digests |
| `analyses` | Saved analyses: store, handler, member queries, chart rules, the analysis tools |
| `analytics` | The browser analytics client |
| `api-explorer` | The API explorer's model, request input and code samples |
| `assistant` | The app's draft and Production chats: prompts, tool registry, tool handlers, threads, memory |
| `audit` | Audit events, actors, the audit store and its view |
| `billing` | The plan catalog, allowances and their refusals, the AI credit ledger |
| `chat` | The chat engine every surface runs: loop, tokens, transcript, questions, limits |
| `chat-record` | The trace behind each answer, feedback on it, and corrections |
| `cli-auth` | CLI device sign-in: device codes, approval, PKCE, rate limits |
| `clickhouse` | ClickHouse connections: stored connections, connection links, sample policy, query history store |
| `client` | Browser-only helpers: fetch, hooks, browser and sidebar state, the auth client |
| `client-contract` | The live client contract and schema hashes for generated clients |
| `code` | Generated code members copy: JS literals, the CLI command |
| `config` | Server environment and gateway limit settings |
| `connect` | Connect-your-app guide snippets and React setup |
| `connector` | The Claude connector: its routes, tools, prompts and draft runner |
| `contracts` | Reading a published contract: accessors, fingerprints, what a release can serve |
| `control-plane` | Releases and activation: active contract, authoring source, drafts, deployment operations |
| `cron` | Cron route authentication |
| `customer-access` | Customer access: modes, auth presets, Prove it, the tenant service and sync handler, JWT issuer |
| `customer-app` | The customer app listing, discovery, sign-in and token |
| `customer-context` | Notes for customers' assistants |
| `customer-gateway` | The customer origin's request dispatcher, and Prove it's wiring to it |
| `dashboards` | Dashboards: store, tiles, filters, export, tags, the dashboard tools. Who may open one is decided in `access.ts` alone |
| `dataset-access` | Which datasets a member may use, decided in `member.ts` alone and required by every query's envelope; the limits' store |
| `datasets` | Client view models for the Data Model page and canvas |
| `db` | Database helpers (`atomically`, LIKE patterns); the schema is in `src/db` |
| `deployment-credentials` | Deployment credential tokens and store |
| `deployments` | Code drafts, promotion, deployment pages, draft impact and replay (`impact/`) |
| `embed-access` | Embed permission sets and field visibility, used by every customer surface |
| `embed-admin` | Browser code for the customer access pages: requests, field catalog, permission set form |
| `embed-chat` | The embedded chat surface: handler, threads, usage |
| `embed-jwt` | Customer JWT issuers: JWKS, verification |
| `embed-settings` | Embed settings: allowed origins, CORS, frame policy, tenant limits |
| `embed-tokens` | Embed tokens: minting, constraints, the authenticator that dispatches to each verifier |
| `end-user-auth` | Authenticating an end user's request |
| `endpoints` | Endpoint addressing: customer hosts and paths, route targets, MCP URLs, app origin |
| `entitlements` | Which plan the instance is on, licence keys, what a plan includes |
| `execution` | The executor service client: destination, connection client, in-flight executions |
| `gateway` | Gateway REST: execute and resource handlers, dataset dispatch, admission, settling |
| `gateway-credentials` | Gateway (API key) credentials: tokens, permissions, tenant authority |
| `health` | Readiness checks |
| `http` | Request helpers: no-store JSON, same origin, bounded bodies, CSP reports, safe callback URLs |
| `limits` | Rate and concurrency limiters, the credential permit |
| `mail` | Sending email, over SMTP or Resend |
| `management-tokens` | Management tokens: policy, token, audit |
| `mcp` | The MCP gateway: authorization, sessions, execution, schema notes, draft-pinned targets |
| `mcp-catalog` | What an MCP client discovers: the authorized catalog, agent guidance, hosted schemas, request budget |
| `mcp-oauth` | MCP OAuth: consent policy, provider grants, metadata |
| `members` | Member offboarding across credential stores (`revokeMemberCredentials`) |
| `onboarding` | The first-run flow: stage, events, preference, agent prompts |
| `operations` | The public API facade (`parity.json` is read by a script) |
| `organizations` | Organisations: capabilities, request context, acting member, access policy, member management |
| `privacy` | Removing credentials pasted into chat or feedback |
| `project-connection` | Reading, testing and saving a project's ClickHouse connection and databases |
| `projects` | Projects and deployment targets: provisioning, selection, endpoint slugs |
| `request-logs` | Request logs: recorders, query, filters, access refusals, tenant activity |
| `secrets` | Ciphers (KMS, runtime; `cipher.ts` is imported by path from executor tests), bearer tokens, PKCE |
| `self-hosted` | Start-up, migrations, the scheduler and its jobs, headless setup, telemetry, certificate checks |
| `semantic-draft` | The draft data model (below) |
| `sign-in` | Which sign-in methods are on, and who may create an account |
| `signing-keys` | Hosted signing keys: JWKS, verification |
| `telemetry` | Tracing, redaction, gateway telemetry |
| `tenant-mcp` | Tenant MCP sign-in: OAuth, OIDC clients, grants, ID tokens |
| `text` | Plain-text helpers: `plural` and friends, HTML escaping |
| `uploads` | CSV uploads: presigned posts, jobs, the upload database |
| `usage-metering` | Usage recording and overview |

`lib/semantic-draft` keeps its entry points at the root (`draft-view`,
`draft-state`, `save`, `request`, `fix-request`) and the rest in subfolders.
Each subfolder imports only the ones above it in this table (the ratchet fails
on a two-way pair between them):

| Subfolder | What it holds |
| --- | --- |
| `contract/` | Item inputs (measure, dimension, filter, access, advanced field), dependencies, field filters, formulas, field suggestions, join labels, the empty contract |
| `issues/` | Onboarding issues from the first pass's findings and their resolutions, measure finding choices, not-included reasons, table blockers |
| `setup/` | Pre-draft setup: the setup answers, pre-draft questions, discovered-table setup |
| `checks/` | The gates and gate types, protocol issues, issue paths, number checks, anchor search, measure confidence and confirmations, held reasons |
| `edits/` | The member's item editors and the gate-issue-to-field mapping (they re-run the static gates, so they sit above `checks/`) |
| `ledger/` | The pure ledger: the entry and document-decision types, the record builders (draft, anchor, join, column semantics, number checks) and their fingerprints, the ledger context, measure confidence read from a ledger |
| `draft/` | Draft storage: the `store` barrel (draft record, chat quota, evidence store, reset, names), draft errors, the business profile |
| `eligibility/` | What can publish on its own: publication eligibility, partial selection, holds (document decisions check it, publishing acts on it) |
| `documents/` | The draft's documents, document proposals and decisions, and their store |
| `evidence/` | What reads storage or the draft: the ledger store (draft and published ledgers), query history and its join hints, number findings (with currency and customer scope; they read the business profile) |
| `publish/` | The bundle builder and gates (`publish`), partial publish, the publication plan, measure confirmation |
| `runs/` | Check runs: producer, worker, store, state |
| `review/` | Diffs, row changes, merges, change sets, review and conflict comparisons |
| `tools/` | The draft tools: registry, schemas and inputs (with the schema snapshot), tool edits, `check_join`, `confirm_measures` |
| root | The entry points above; `draft-state` is the type `draft-view` builds |
| `client/` | Browser-side draft code: fetch, save task, measure editor, pending edits, chat events, measure review, worth-knowing answers |

The ledger is split three ways because `checks/` and draft storage sit between
its parts: `issues/` is below `checks/` (the gates read issues and
resolutions), `ledger/` is above `checks/` (its records carry the checks'
fingerprints) and below `draft/` (reading a draft builds its ledger entries),
and `evidence/` is above `draft/` and `documents/` (its stores write the draft
and read document proposals).

Eligibility sits in its own folder below `documents/`: resolving a document
proposal checks it, and publishing (which reads the ledger store, which reads
document proposals) builds on it, so no subfolder loop is left.

### Rules and how they're enforced

| Rule | Enforced by |
| --- | --- |
| `lib/` never imports `components/` or `app/` | eslint `import/no-restricted-paths`; the ratchet |
| `components/` never imports `@/db`, `next/headers`, `drizzle-orm` or `server-only` | eslint; the ratchet (`db`) |
| `components/ui` imports only other primitives, `lib/utils`, `lib/client/browser-state` and `lib/client/sidebar-state` | eslint |
| `app/` reads data through `lib/`, not `@/db` or `drizzle-orm` (except `app/api/readyz`) | eslint |
| Only `app/` and `lib/connector` import `lib/operations` | eslint |
| `packages/embed` never imports the app (`@/…` or `apps/`) | eslint |
| No two-way imports between `lib/` folders, or between `lib/semantic-draft`'s subfolders (the baseline is empty) | `scripts/check-lib-graph.mjs` |
| No file-level runtime import cycles among `lib/` files (the baseline is empty) | `scripts/check-lib-graph.mjs` |
| A `.tsx` in `components/ui` or `packages/embed/src/ui` that uses hooks or handlers says `"use client"` | `client-directive.test.ts` in each folder |

Test files (`*.test.ts(x)`, fixtures, `src/isolation`) are exempt from the
import rules. File-level cycles are checked by the ratchet, not eslint:
`import/no-cycle` made `eslint .` about three times slower. The eslint zones
are in `eslint.config.mjs`.

### The folder ratchet

`pnpm lint` runs `node scripts/check-lib-graph.mjs`. It builds the folder-level
graph of non-test files (`lib/<x>`, `components/<x>`, `app`, `db`, root files;
static, type-only and dynamic imports, `@/` or relative). `lib/semantic-draft`
is also split into its subfolders, with its root files as
`lib/semantic-draft/(root)`. It also builds the file-level graph of non-test
`lib/` files over static runtime imports only: `import type`, specifier lists
of only `type` names and dynamic `import()` don't count, so a lazy import
(`organizations/acting-member` imports `@/auth`, which imports it) isn't a
cycle. It compares both with `scripts/lib-graph-baseline.json`:

- a two-way pair between `lib/` folders or between `lib/semantic-draft`
  subfolders, or a `lib → components`, `lib → app` or `components → db` edge,
  that isn't in the baseline fails, with one example import for each
  direction;
- a file-level cycle that isn't in the baseline fails, with one example loop.
  The baseline lists a cycle as its strongly connected component (every file
  in it, sorted), so a file joining a known cycle fails too;
- a baseline entry that no longer occurs also fails, so the baseline only
  shrinks. When a move breaks a cycle, delete its line in the same PR.

All three baselines are empty. The check takes well under a second.

Fix a new pair by moving the shared piece down a layer (usually a type or a
leaf helper), not by adding it to the baseline. `node
scripts/check-lib-graph.mjs --print` prints the current graph in baseline form;
`node scripts/test-lib-graph.mjs` is its self-test.

### Moving code

A stale `vi.mock` path doesn't fail typecheck: it silently stops mocking. After
moving a file, search for its old path, move its `__fixtures__/` with its tests,
then run `pnpm lint`, `pnpm typecheck` and `pnpm test`.
