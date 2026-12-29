# Design decisions

Comments in the code cite decisions by number, some with a section
("decision 0019 §3"). This page says what each one settled. The numbers are
kept from the records these summaries come from, so there are gaps: a missing
number is a decision about something this repository doesn't hold.

"RFC" numbers in comments are a different series: they are the hypequery
SDKs' own, in
[`specs/security-protocol/rfc`](../../specs/security-protocol/rfc).

A **tenant** in the code is a customer of a project, which is also what the
app's screens call them. An **end user** is one of a customer's users.

## 0002: One invocation contract

REST and MCP both turn a request into the same semantic query and hand it to
the same executor. Failures fall into a closed set of categories, and no
exception from ClickHouse or a library reaches a caller.

## 0003: MCP tools come from the published model

- One catalog and schema generator, in `@hypequery/datasets`, describes the
  published datasets. Nobody maintains field lists by hand.
- What an agent sees leaves out physical table names, SQL, credentials and
  tenant keys.
- Tool results are structured, with the same rows as REST.
- Errors use nine categories, each with a safe message, and say whether to
  retry, correct the input or list the tools again.

## 0006: Datasets are the only thing you can query

Metrics are measures on a dataset. The app doesn't host named queries or run
customer code.

## 0007: One host per project

Each project's endpoints are served from its own host,
`{slug}.{customer domain}`, never from a host under the app's own. The slug is
one DNS label, allocated once and unchanged by a rename.

## 0008: Queries run in a separate executor

- The web service signs the caller in, resolves the tenant and the release,
  applies its limits and records the outcome. It never opens a ClickHouse
  connection with a saved credential.
- The executor takes a small envelope with no credential, SQL or host in it,
  reads the release and credential itself, and checks authorisation again.
- Each request is pinned to one activation. A stale one is refused, not run
  against a newer release.
- Both sides limit admission, and any wait is bounded. The web service
  doesn't retry a query the executor may have run.

## 0010: Safety limits are not plan allowances

Rate, concurrency and daily limits protect the instance and the ClickHouse
behind it, per caller, user, tenant, project and organisation. A plan's
allowances are counted separately. The values are in
[app-architecture.md](./app-architecture.md#gateway-execution-limits).

## 0014: One product, for a team and its customers

- **§3 Drafts.** Every change is made in a draft, checked, reviewed and
  published. If the live model moved since the draft began, publishing stops
  and shows the comparison.
- **§4 Roles.** Roles belong to the organisation. Owners and Admins manage
  everything; Developers edit, publish and roll back; Analysts ask questions
  and use dashboards.
- **§5 The assistant.** It sees schema, column statistics and the example
  values you allow, and query history when that is on. All of it is treated as
  untrusted text. Credentials are never put in a prompt. Chats are kept 90
  days after last use.
- **§6 Embedded chat** answers from the published model only, as the end user.
- **§7 Plans.** Where plans are sold, monthly executions are a soft limit with
  a hard cap above them; AI credit, projects and seats are hard limits. A
  self-hosted instance's plan has no allowances.
- **§8 Projects replace environments.** A project has one live release, one
  ClickHouse connection and its own keys. A draft's staging URL is its only
  other surface.

## 0015: Embedded chat and dashboards

- **§1 Identity.** An end user is named by a short-lived token your backend
  asks for, or by your identity provider's own JWT.
- **§2 Tenants and permission sets** are registered per project. hypequery
  keeps no directory of your end users, and logs name them by pseudonym.
- **§4 Host filters.** The page around an embed can pass filters. They only
  narrow what an end user could already see, and are not a security boundary.
- **§5 Answers.** Each answer is a semantic query and a chart. Every number
  comes from the rows, never from the model's text, and rules choose the
  chart type from the query's shape.
- **§7 Dashboards** are versioned documents of tiles, each a semantic query and
  a chart. A saved answer is a dashboard with one tile.
- **§8 One SDK**, `@hypequery/embed`: a hosted frame, React components, or
  hooks. A framed embed gets its token by `postMessage`, never in a URL.
- **§9 Threads** are stored on the server, private to the end user, and kept
  90 days after last use.
- **§10 The app's own chat** shares the answer card, charts and query tool
  with the SDK, and queries as the signed-in member.

## 0016: Wait before refusing

Identical requests in flight share one execution, within one caller only. A
request with no free slot waits a bounded time before it is refused.

## 0017: Query limits follow the connection

A connection can set how long one query may run, from 30 to 300 seconds. The
thread, memory and result-size limits are the executor's
([abuse-and-dos-protections.md](./abuse-and-dos-protections.md)). A
`readonly = 1` user's own profile applies instead.

## 0018: One connection, several databases

- A connection has a default database and a list of databases that discovery
  may read. A table in the default one keeps its bare name; others are
  `database.table`.
- **§4** That list is not access control. What hypequery can read is decided
  by the grants of the ClickHouse user you give it.

## 0019: One registry of operations for the API, the CLI and agents

- **§3 Capped authority.** A token or grant carries at most what its member
  may do, checked against their live role on every call.
- **§4 One member connector.** A team member's agent connects to `/mcp` on the
  app's host and names the project in each call.
- **§6 One error envelope**: `code`, `message`, `hint`, `docsUrl`,
  `category`, `retryable`, `correctable`, `requestId`.
- **§7 Parity.** What the app can do, the API can do, apart from exemptions
  `scripts/check-operation-parity.mjs` records with a reason.
- **§9 Feedback** from agents is stored in the instance's own database and
  grouped daily.
- **§10 Editing from an agent.** A member can onboard a project and change its
  model from their own agent. The agent does the reasoning; the app runs no
  model for it.
- **§13 Customers' agents.** A customer's user can connect an agent by signing
  in with that company's identity provider. The grant is bound to one project,
  tenant, person and permission set.
- **§14 The connector as an app.** The connector meets what an agent's
  directory asks for: tool annotations, OAuth metadata, and privacy and terms
  links.
- **§15 Signing keys.** The app can issue a project Ed25519 signing keys. It
  shows the private half once and stores the public half. They are separate
  from the project's own JWT issuer.

## 0020: A model lives in one place

- A project's model lives in the app or in a repository, and is edited there.
  Nothing syncs between them.
- **§5** The first deploy from the CLI makes a project code-owned. A deploy
  that would replace a model made in the app asks first.
- **§6** On a code-owned project the server refuses edits from the app, the
  assistant and the connector.
- **§7** An agent with a repository writes code and deploys it. An agent
  without one builds in the app.

## 0021: Only the executor opens ClickHouse credentials

The web service seals a credential and can't open it. Its queries through a
saved connection are sent to the executor, which holds them read-only. Each
opened credential is logged without its value.
[threat-model.md](./threat-model.md) covers what this does and doesn't stop.

## 0022: The team's view

The team can see every customer's data in the app. A customer never sees
another's.

- **§1** Every role holds `data:all-customers`, for the app's own chat and
  dashboards and the member connector.
- **§2** API keys, end-user tokens and customer hosts can never ask for it.
  It is an argument in code, not a request field.
- **§4** An answer over customers' data says it covers every customer.
- **§5** A dashboard is private to the member who made it until they share it,
  and shared ones are read-only to others. A tag limited to groups narrows who
  sees a shared one; it doesn't change what anyone may query. A dataset limited
  to groups does: no other member, except Owners and Admins, can query it.
- **§6** It applies in the app's chat, dashboards and draft chat, and in the
  member connector. The API explorer keeps showing what an API caller gets.

## 0023: Uploaded CSV files

Uploads are off unless an object store is configured
([local setup](./csv-uploads-local-dev.md)).

- **§2** Each project gets its own ClickHouse database and a read-only user
  that can read nothing else.
- **§4** A separate ingest worker does every write, with its own Postgres role.
- **§5** The web service never connects to the upload store or holds its
  admin credential.
- **§6** Uploads are kept until someone deletes them.
- **§8** File size, table count and daily quota are limited per project and
  organisation.

## 0024: Notes for the assistant, in layers

- **§1** An organisation's business context is for its own team. A caller
  scoped to a tenant never gets it.
- **§3** Notes for all customers, and for one customer, are plain text of at
  most 2 KB. They give the model background and can't loosen a limit or widen
  what it may query.
- **§6** Both are edited on one page in Settings.

## 0025: Changing customer access from an agent

- An agent can read and change permission sets, tenants and limits, for a
  member who may. Destructive changes need `confirm: true`.
- **§4.2** Notes for customers (0024) can't be changed from an agent: a saved
  note reaches every end user's next chat turn.

## 0027: A cloud KMS is optional

AWS KMS or Google Cloud KMS can hold the encryption keys in place of the
sealing keys. Scheduled jobs can be started by an external scheduler instead of
the web service.

## 0031: Who sees SQL

The executor compiles a query and can return its SQL without running it. Only
members with `query:view-sql` (Owners, Admins and Developers) see it, and only
in the app. It is never returned to an API key, an agent or an end user.

## 0032: Two-stage calculations are measures

- A value aggregated twice (an average of per-customer totals) is a measure on
  the dataset, not an option on a chart.
- **§5** A chart keeps ways of viewing a measure: running, rolling, share of
  total, compared with an earlier period. A filtered or derived number made on
  a chart can be saved as a measure in a draft.

## 0034: Open source and self-hosting

- **§1** Everything outside the `ee/` directories is Apache-2.0.
- **§2** One codebase, with plans instead of editions. Features ask whether the
  plan has an entitlement; nothing else asks how the instance is hosted.
- **§3** Everything that keeps customers' data apart is free, and so is every
  sign-in provider.
- **§4** `ee/` holds what only a hosted service needs, and the paid
  self-hosted features. The audit log is recorded on every plan; reading it in
  the app is the paid part.
- **§5** A licence key unlocks `ee/` features. It is signed and checked offline.
  Admins are told 30 days before it ends, its features stay on for 14 days
  after, and then only those turn off. Only a licence that says so lets
  telemetry be turned off.
- **§6** Without a KMS, the web service seals credentials with a public key and
  the executor holds the private one.
- **§7** The executor reaches private ClickHouse hosts only if the operator
  lists them. Link-local and cloud metadata addresses are always refused.
- **§8** Each project has its own origin, so one project's page can't read
  another's.
- **§9** Email and password sign-in by default; other providers by
  configuration. The first account owns the instance.
- **§10** One machine, with Docker Compose. Migrations run when the web service
  starts, and jobs are leased through Postgres.
- **§11** Telemetry is IDs and bucketed counts every 12 hours, listed in
  [telemetry.md](./self-hosting/telemetry.md), and can be turned off.
- **§13** A self-hosted instance links to a page for asking us to run it.
