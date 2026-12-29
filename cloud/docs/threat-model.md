# Threat model: a self-hosted instance and its executor

This describes what the code does for an instance run with Docker Compose
([`deploy/compose`](../deploy/compose), [self-hosting](./self-hosting/README.md)):
`postgres`, `web`, `executor` and an optional `caddy` proxy on one machine. It
is the model the code implements. Where a control is
missing, or holds only if the instance is run a certain way, it is listed as a
residual risk.

There is no hosted service behind an instance. Whoever runs the machine holds
every key, and nothing here protects against them.

Two things in the repository are outside this model:

- **CSV uploads** into a ClickHouse the instance manages
  (`apps/executor/src/ingest`). They are off unless `UPLOAD_S3_BUCKET` or
  `UPLOAD_GCS_BUCKET` is set, and the Compose file neither sets them nor runs
  the ingest worker. Turning them on adds data the instance itself holds, a
  write path, and the one exception to "never write to ClickHouse" below.
- **A cloud KMS in place of the sealing keys**
  (`packages/execution-contract/src/kms.ts`, `gcp-kms.ts`). The split between
  `web` and `executor` is then made by the key permissions you grant, not by
  which process holds a key. With AWS KMS nothing in the web service's code
  refuses to decrypt a ClickHouse credential, so its role must not be allowed
  to. The rest of this document assumes sealing keys.

## What we protect

| Asset | Where it lives | Worst outcome |
|---|---|---|
| Data in ClickHouse | Your ClickHouse | One tenant (a customer of a project) or organisation reads another's rows |
| Saved ClickHouse credentials | Postgres (`encrypted_secret`): AES-256-GCM under a data key sealed to the executor's X25519 key. The private key is `HYPEQUERY_SEALING_PRIVATE_KEYS` in `executor.env` | Credential disclosure or misuse |
| Published models and their source | Postgres (`deployment_release`, `deployment_bundle`) | Tampering changes what is served; source disclosure |
| API keys and deploy keys | Postgres (`gateway_credential`, `deployment_credential`), as domain-separated SHA-256 hashes | A forged or stolen key acts as a customer |
| The web service's own secrets (identity-provider client secrets, refresh tokens) | Postgres, AES-256-GCM under `HYPEQUERY_WEB_SECRETS_KEYS` in `web.env` | Disclosure of those secrets |
| Team sessions and end-user (embed) tokens | Signed with `BETTER_AUTH_SECRET` and `EMBED_TOKEN_SIGNING_KEYS` in `web.env` | A forged session or token acts as a member or as any tenant |
| Request history | Postgres (`gateway_request_log`), kept 7 days | Leaking query arguments, which can hold customer data |
| The instance's own secrets | The env files beside `docker-compose.yml` (`web.env`, `executor.env`, `postgres.env`) | Control of the instance |

## Actors

- **The operator**: whoever runs the machine. Holds the env files, the Docker
  host and Postgres. Fully trusted; not defended against.
- **Anonymous internet**: reaches the proxy on both origins, so the app's
  sign-in pages and every project's endpoints. Can create an account until
  sign-up is closed (residual risks).
- **Customer backend**: holds an API key for one project, and may be a
  _trusted backend_ that asserts tenants.
- **End user of a customer app**: reaches a project's endpoints through the
  customer's backend, or directly with a short-lived end-user token.
- **MCP client or agent**: holds a key or an OAuth grant. Its tool arguments
  may be written by a model under prompt injection.
- **Organisation member**: a browser session on the app's host, with one of
  the roles in `apps/web/src/lib/organizations/capabilities.ts`.
- **Another tenant in the same project**, and **another organisation** on the
  same instance, sharing the executor.
- **Whoever controls a connected ClickHouse host and its DNS**: a legitimate
  role, and also a way to attack the executor's network position.
- **Supply chain**: npm dependencies, base images and the published images.

## Trust boundaries

```text
 internet
    │  ports 80 and 443
    ▼
 caddy (or your own proxy)
    │    TLS for the app's host and for *.<customer domain>
    ▼  (http: web:8080 on the Compose `edge` network, or 127.0.0.1:3000 on the host)
 web: the app, the /v1 API, every project's REST and MCP endpoints, sign-in
    │    authenticates, resolves the project, tenant and release, admits,
    │    records; seals ClickHouse credentials and cannot open them
    ▼  (http on the Compose `backend` network, bearer token, bounded envelope)
 executor: on `backend` only, which the proxy is not on, and not published
    │    re-validates, re-authorises in the data plane, opens the credential,
    │    plans, runs; returns only closed envelopes
    ▼  (saved credential, read-only, resource-limited)
 your ClickHouse
```

`postgres` sits beside `web` and `executor` and is not published either. The
two connect with different roles: `web` as the database's owner (it runs the
migrations), `executor` as a role that can only read a fixed list of tables.

The instance serves two origins: the app's host for the team, and
`{slug}.<customer domain>`, one host per project, for customers' browsers and
agents ([DNS and the proxy](./self-hosting/proxy-and-dns.md)).

`web` also makes calls that leave the instance: to the Anthropic API when
`ANTHROPIC_API_KEY` is set ([what the assistant may send](./assistant-sample-policy.md)),
to your mail and sign-in providers, to a customer identity provider's key set
([tenant authority](./tenant-authority.md)), instance telemetry unless
`TELEMETRY_ENABLED=false` ([telemetry](./self-hosting/telemetry.md)), and a daily
read of this repository's release tags from GitHub unless
`UPDATE_CHECK_ENABLED=false`.

## Draft staging access

Credentials are shared across a project on purpose: an API key or an MCP OAuth
grant works on Published and on that project's draft staging URLs. An OAuth
grant approved on a draft URL is issued for the project, so it also works on
Published. Staging is a preview of an unpublished model, not a separate
credential or tenant boundary. Tenant policies and limits still apply.
End-user tokens are refused on draft routes.

`web` resolves a draft to its project and the draft's saved release before it
calls the executor. The executor checks again in its own read of Postgres: the
draft must belong to the project and be open, and the pinned release must be
that draft's latest saved release and belong to the project
(`DRAFT_RELEASE_SQL` in `apps/executor/src/state.ts`). A draft request is not
checked against the project's live activation. A request already resolved when
a draft is deleted may finish.

Only an owner or admin can reset a project's data model, which drops its
drafts.

## What the executor is trusted with

- **Contracts:** it reads the exact activation it's asked for, from Postgres,
  never from the request. A stale activation is refused rather than executed
  against a newer release. Draft invocations instead pin the draft's saved
  release as described above.
- **Opened ClickHouse credentials:** it is the only service that can open
  them. `web` seals with the public key (`HYPEQUERY_SEALING_PUBLIC_KEY`) and
  refuses to start if it is given the private one
  (`apps/web/src/lib/secrets/local-sealing-cipher.ts`). An opened credential
  exists only in the executor's memory, for the project in the request, under
  the context `clickhouse-credentials:<organisation>:<project>` (or the legacy
  environment that became that project); a secret moved to another project's
  connection fails before a key is used. Each open is logged as
  `executor_secret_decrypted`, without the value. The data key is zeroed after
  use. Pools are keyed by project _and_ credential generation, and a rotated
  generation's pool is retired.
- **The app's own read-only queries** (discovery, checks, query history, the
  access probe) through a saved connection, at `/v1/connection-queries`. The
  executor resolves the connection from Postgres, holds the query read-only,
  applies the network guard, and returns ClickHouse's raw answer, never the
  credential. No route returns or re-seals a credential.
- **The principal and tenant `web` resolved:** carried on the authenticated
  internal channel. The data plane re-applies roles, scopes, field visibility
  and the dataset's tenant predicate. It can't widen them.

## What the executor must never do

- Take a ClickHouse credential, a host, or a worker address from any request,
  or SQL or a physical source from a dataset query. Neither envelope has a
  field for them. The one route that takes SQL is `/v1/connection-queries`,
  for the app's own probes: it is held read-only and accepts no setting that
  changes who the query runs as (`user`, `role`, `profile`, `database`).
- Log request bodies, query arguments, tenant IDs, SQL, result rows,
  credentials, or environment values. A request's log lines carry only its
  request, trace, organisation, project and secret IDs, the dataset name, the
  activation, durations, counts and closed outcome codes
  (`apps/executor/src/operational-logs.ts`).
- Return ClickHouse's text to a customer's caller. Every invocation failure is
  a closed protocol category and code; even ClickHouse limit errors are
  rewritten. Two routes answer `web` with more, and `web` decides who sees
  it: `/v1/connection-queries` returns ClickHouse's own answer, and
  `/v1/semantic-compilations` returns the SQL a dataset query would run, shown
  only to members who hold `query:view-sql`.
- Write to ClickHouse or change its schema. Every connection is read-only: the
  executor sends `readonly = 2`, except to a `readonly = 1` user, which is
  already read-only and refuses any setting that differs from its profile. For
  those users the executor sends no settings, so cancellation and the
  per-query limits hold only where the profile sets them; setup warns with
  what is missing and how to fix it, without blocking the save.
- Write to Postgres. Its role has `SELECT` on the eight tables in
  `packages/execution-contract/src/executor-tables.ts` and nothing else. The
  Compose init script creates the role and `web` grants it at start-up. The
  executor refuses to start if `EXECUTOR_DATABASE_URL` is the `DATABASE_URL`
  in its own environment; it cannot tell if the owner's URL is given to it
  under its own variable alone.
- Seal a secret. It holds the private key and only opens.
- Connect to an address the network policy refuses. By default that is every
  private, loopback, link-local and reserved address. An operator can allow
  private hosts and ranges (`HYPEQUERY_CLICKHOUSE_ALLOWED_HOSTS`,
  `HYPEQUERY_CLICKHOUSE_ALLOWED_IP_RANGES`); link-local addresses, which carry
  cloud metadata services, stay refused whatever is listed
  ([ClickHouse on a private network](./self-hosting/clickhouse.md)).
- Be retried by `web`. A lost response is not proof the query didn't run, so
  `web` returns a retryable failure and the caller decides. The executor
  itself sends a ClickHouse query a second time, once, only when the
  connection failed before ClickHouse answered
  (`apps/executor/src/clickhouse-retry.ts`); see residual risks.

## Threats and controls

| Threat | Control | Evidence |
|---|---|---|
| **Cross-organisation access** on the shared executor | The organisation, connection and release are resolved from Postgres by project ID, never from the request. Pools and catalogs are keyed by project and credential generation. Admission is per instance, per organisation and per project | `apps/web/src/isolation/`, `apps/executor/src/organisations.isolation.test.ts`, run in CI against a migrated Postgres |
| **Cross-tenant access** in one project | For a customer's request the tenant is resolved by `web` from the credential's policy (bound tenants, or an explicit trusted backend) or from the end-user token, never from tool arguments or the body. The dataset's `tenantKey` predicate is enforced in the data plane. No API key, end-user token or tenant MCP grant can query across tenants. Members of the organisation can, in the app (residual risks) | [`tenant-authority.md`](./tenant-authority.md); `apps/web/src/isolation/`; `executionTenant` in `apps/executor/src/execution.ts` |
| **A member querying a dataset limited to groups they aren't in** | `web` reads the member's role, groups and the project's limits on each request, never the licence. Every query's envelope is built from that answer, and the data plane refuses a closed dataset, and any join or measure that reaches one, as an unknown one. Lists, prompts and screens are narrowed as well, and what can't be narrowed (drafts, old versions, source) is refused. So are publishing and rolling back, by session, management token or CLI sign-in. A limit that no longer finds its dataset closes every newer one | `apps/web/src/lib/dataset-access/`; `apps/web/src/lib/control-plane/access.ts`; `semanticEnvelope` in `apps/web/src/lib/gateway/semantic-envelope.ts`; `dataset-access.isolation.test.ts`, `apps/executor/src/execution.test.ts` |
| **Prompt-injected MCP tool calls** | Tool arguments can't select a tenant, project, or activation. Errors are closed. Discovery is per principal | `apps/web/src/lib/mcp/execution.ts` |
| **Stale or tampered release** executed | Content-addressed bundles, checked again when the executor reads them; exact activation pinning; stale refusal | `apps/executor/src/state.ts` |
| **Forged gateway or service calls** | API keys are stored as hashes, expire after at most 90 days, and are revocable. The executor checks its service token (constant time) before reading the body | `apps/web/src/lib/gateway-credentials/`, `apps/executor/src/service.ts` |
| **SSRF through a ClickHouse host** | The connection test applies the network policy when a connection is saved; the executor applies the same policy to every socket's resolved address, and to IP literals before opening the credential | `packages/execution-contract/src/network.ts`, `apps/executor/src/network-guard.ts` |
| **SQL injection** through query values | Identifiers come from the validated contract; values are escaped by the query builder; connections are read-only | Residual: values are not bound on the server |
| **Resource exhaustion** | Layered limits, from body ceilings to per-query ClickHouse limits and cancellation | [`abuse-and-dos-protections.md`](./abuse-and-dos-protections.md); `apps/executor/src/admission.ts`, `apps/executor/src/query-limits.ts` |
| **Credential disclosure in logs or errors** | Closed envelopes; allow-listed operational logs; request history stores validated query bodies but no rows or credentials | `apps/executor/src/operational-logs.ts`; [`request-log-retention.md`](./request-log-retention.md) |
| **Credential theft from the web service or the database** (one runtime that can both read sealed secrets and open them) | `web` holds only the public sealing key, so it and anyone reading Postgres get ciphertext. Queries through a saved connection run in the executor. Not closed: repointing a connection's host (residual risks) | `packages/execution-contract/src/local-sealing.ts`; `apps/web/src/lib/clickhouse/stored-connection-query.test.ts`, `apps/executor/src/connection-queries.test.ts` |
| **Key misuse** | Purposes are separated by key: ClickHouse credentials under the sealing pair, the web service's own secrets under `HYPEQUERY_WEB_SECRETS_KEYS`. `web` refuses to start with `HYPEQUERY_SEALING_PRIVATE_KEYS`, or with a private key in place of the public one. A sealed secret is bound to its organisation, project and purpose. Each variable takes several keys, so a new key can be brought in while secrets under the old one stay readable | `apps/web/src/lib/secrets/local-sealing-cipher.ts`; [key rotation](./self-hosting/upgrades-and-backups.md#rotate-keys) |
| **A page on a project's host reading a team session** | The app and the projects are separate origins: `web` refuses to start if the app's host is on or under the customer domain, and session cookies are host-only. Session-authenticated gateway calls must be same-origin | `customerDomainProblems` in `apps/web/src/lib/endpoints/customer-host.ts`; `apps/web/src/isolation/session-cookies.isolation.test.ts` |
| **Browser attacks on the app UI** | Security headers; nonce-based CSP (no inline script, no third-party origin, except the PostHog ingestion host in `connect-src` when the image is built with product analytics), enforced by default in the published images with `CSP_ENFORCE=false` as the opt-out, violations logged; the hosted embed's policy is always enforced | [`apps/web/SECURITY.md`](../apps/web/SECURITY.md), `apps/web/security-headers.mjs` |
| **A stranger making the proxy request certificates** | Before each on-demand certificate, Caddy asks `web` whether the host is an existing project's. The bundled Caddyfile answers 404 for `/api/self-hosted/*` on the app's host | `deploy/compose/Caddyfile`, `apps/web/src/lib/self-hosted/certificate-ask.ts` |
| **Vulnerable dependencies or a tampered image** | CI audit gate on high and critical production advisories; Dependabot. Release images are signed and carry provenance and an SBOM. An instance gets a fix only when its operator pulls a newer image | `.github/dependabot.yml`; [verifying an image](./self-hosting/upgrades-and-backups.md#verifying-an-image) |

## Residual risks

| Risk | Why it stands | Evidence or status |
|---|---|---|
| The executor must stay off the public network, and that is the operator's job | The Compose file does not publish it, and puts it on a `backend` network that only `web`, Postgres and the demo ClickHouse share, so the proxy cannot reach it. Any container you add to `backend` can, and its `/healthz` and `/readyz` need no token. Every other route needs the bearer token. The hop from `web` is plain http, which `web` accepts on a self-hosted instance. If you move the executor to another machine, keep that hop on a private network or give `HYPEQUERY_EXECUTOR_URL` an https address | `deploy/compose/docker-compose.yml`, `apps/web/src/lib/execution/executor-destination.ts` |
| Static executor service token with no overlap window | One value, `HYPEQUERY_EXECUTOR_TOKEN`, in `web.env` and `executor.env`. Changing it means restarting both, and calls are refused in between | [Rotation](./self-hosting/upgrades-and-backups.md#the-executor-token-and-database-passwords) |
| Anyone who can read `executor.env` can open every saved ClickHouse credential | So can anyone with root on the machine or access to Docker. The split between `web` and `executor` protects against a compromise of the web process and against a read of the database, not against the host | Open |
| A backup is only as safe as where the env files are kept | A Postgres dump holds sealed credentials but not the key that opens them, and API keys only as hashes. It does hold models, request history and member accounts. A dump stored with `executor.env` opens the credentials too | [Back up](./self-hosting/upgrades-and-backups.md#back-up) |
| A compromised web service can still query through saved connections | It holds the executor token, so it can run read-only SQL while it's present, though it can't open a credential itself. It also holds the session and embed-token signing keys and the database owner's password, so it can act as any member or tenant. The executor's `executor_secret_decrypted` lines say which projects were reached, but Compose keeps only the last 50 MB of each service's log | Open |
| A compromised web service can take a credential away by repointing its connection | The secret is bound to its organisation and project, not to its destination. `web` writes `clickhouse_connection`, so it can change a connection's `host` or `username`; the executor then opens the credential and presents it to that host as HTTP Basic authentication. The network guard refuses private addresses you have not allowed, so a public host the attacker controls is reached. Not mitigated yet: the plan is to seal the host and username with the password and refuse on a mismatch | Open |
| Anyone who can save a connection can aim the executor at any host it may reach | That is any public address, and every private host or range you have allowed. Owners and admins can save a connection, and so can a stranger who signs up and gets an organisation of their own. List the narrowest thing that works | [ClickHouse on a private network](./self-hosting/clickhouse.md) |
| Sign-up is open until you close it | Anyone who reaches the sign-in page can create an account, and without mail configured their address is not verified. Set `AUTH_DISABLE_SIGNUP=true` once the first account exists | [Sign-in and email](./self-hosting/sign-in-and-email.md) |
| Limits keyed by the caller's address trust the proxy | Sign-in and other per-address limits read the address from `X-Forwarded-For`, counted back by `HYPEQUERY_TRUSTED_PROXY_HOPS`. Too high a number, or a proxy that passes the caller's own header through, lets a caller choose their address | [DNS and the proxy](./self-hosting/proxy-and-dns.md); `apps/web/src/lib/http/client-address.ts` |
| With your own proxy, its rules are yours to get right | It must not expose `/api/self-hosted/*`, which says whether a project host exists, and it must forward the original `Host`, which decides the project a request is for | [DNS and the proxy](./self-hosting/proxy-and-dns.md) |
| Members of an organisation can read every customer's rows in the app | Deliberate. Every role holds `data:all-customers` for the app's own chat, dashboards and member connector, and members who can manage API keys can test as any one customer. This never reaches an API key, an end-user token or the customer origin, and the executor refuses it from anything but the member path | `apps/web/src/lib/organizations/capabilities.ts`; [decision 0022](./decisions.md#0022-the-teams-view) |
| A dataset limit doesn't cover deploy keys or API keys | A Developer outside the groups can't publish or roll back, but a deploy key can, so anyone who can change what its pipeline deploys can publish a dataset over another table or a view with the same data. A limit knows a dataset only by its name and tables. Publishing is in the audit log. API keys are not members, so a key reads limited datasets; only Owners and Admins create either kind of key | [Limit datasets to groups](./self-hosting/licence.md#limit-datasets-to-groups) |
| Values escaped client-side rather than bound on the server | Escaping is tested; connections are read-only | Open |
| A query can reach ClickHouse twice | When the connection fails before ClickHouse answers, the executor sends the query once more under a new query id, and the first attempt may still be running. Queries are read-only, so the cost is load, not a wrong result | `apps/executor/src/clickhouse-retry.ts` |
| The gateway limiter falls back to per-process limits if Postgres is unreachable | Logged when it happens (`gateway_limiter_store_unavailable`); the executor's admission is the hard bound | [`app-architecture.md`](./app-architecture.md) |
| Trusted-backend keys let the customer assert any tenant | Explicit, opt-in policy; the customer authenticates their own users | [`tenant-authority.md`](./tenant-authority.md) |
| CSP enforcement can be turned off | Enforced by default. `CSP_ENFORCE=false` makes the app's policy report-only; violations are then only `csp violation` lines in the web log, for the operator to read | [`apps/web/SECURITY.md`](../apps/web/SECURITY.md) |
| No external penetration test yet | Not done | Open |
| The customer-access mode is a set-up choice, not a restriction | "Internal only" and "Only your server calls hypequery" record how a project means to identify its customers. A valid customer token is still accepted in either mode. What it can read is bound, as always, by its tenant, permission set and row policies | `access-matrix.isolation.test.ts` (todo) |
| "Allow CSV and image export" off only hides the download controls | An end user's export is built in their browser from rows their own queries already returned, so there is nothing further for the server to refuse. What they can read is bound by the permission set | `access-matrix.isolation.test.ts` (todo) |
| The allowed-origins list is not applied to embed routes reached on the app's own origin | It is applied on each project's customer origin, where embeds run ([embed-origins.md](./embed-origins.md)). The same routes under `/api/gateway/{project}/embed/` on the app's origin skip the list; they still refuse a request without a valid end-user token | `access-matrix.isolation.test.ts` (todo) |
