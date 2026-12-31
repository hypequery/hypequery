---
title: "Configuration"
description: "Every setting a self-hosted hypequery instance reads, what it does, and how long the instance keeps data."
---

<!-- Written from cloud/docs/self-hosting/configuration.md by scripts/self-hosting-docs.mjs. Don't edit it here. -->

Settings are environment variables in the env files beside
`docker-compose.yml`. `setup.sh` writes every required one; this page lists
them and the optional ones you add. After a change, run
`docker compose up -d`.

The web service checks all of it when it starts and lists every problem at
once, so a wrong value stops the start with the reason in
`docker compose logs web`.

## `.env` (read by Compose)

| Variable | What it is |
| --- | --- |
| `HYPEQUERY_PORT` | The loopback port the app is published on. Default 3000 |
| `HYPEQUERY_APP_HOST` | The app's host, for the bundled proxy |
| `HYPEQUERY_CUSTOMER_DOMAIN` | The domain projects are served under, for the bundled proxy |
| `COMPOSE_PROFILES` | `proxy` runs the bundled Caddy, `demo` the sample ClickHouse |
| `HYPEQUERY_IMAGE_TAG` | The release to run. Default `1`: the latest release of major version 1. A release candidate is named in full ([releases](/docs/self-hosting/upgrades-and-backups#releases)) |

## `web.env`

### Required

| Variable | What it is |
| --- | --- |
| `DATABASE_URL` | Postgres. A password with special characters must be percent-encoded |
| `BETTER_AUTH_SECRET` | Signs sessions. At least 32 characters |
| `BETTER_AUTH_URL` | The app's public URL, such as `https://analytics.example.com`. https, except on localhost |
| `HYPEQUERY_CUSTOMER_DOMAIN` | Projects are served at `{slug}.<this>`. May carry a port. The app's host must not be on or under it |
| `HYPEQUERY_SEALING_PUBLIC_KEY` | Encrypts ClickHouse credentials so only the executor can read them |
| `HYPEQUERY_WEB_SECRETS_KEYS` | Encrypts the web service's own secrets. `version:key`, comma-separated; the highest version writes |
| `EMBED_TOKEN_SIGNING_KEYS`, `EMBED_TOKEN_CURRENT_KEY_ID` | Sign embed tokens. A JSON map of key id to key, and the id that signs |
| `HYPEQUERY_EXECUTOR_URL`, `HYPEQUERY_EXECUTOR_TOKEN` | Where the executor is, and the shared token |
| `HYPEQUERY_EXECUTOR_DATABASE_ROLE` | The executor's database role, granted read access after each migration |
| `HYPEQUERY_TRUSTED_PROXY_HOPS` | How many proxies add an entry to `X-Forwarded-For` after the caller's: 0 behind one proxy, 1 with a CDN or load balancer in front of it ([proxy and DNS](/docs/self-hosting/proxy-and-dns)). 0 to 4 |

### The assistant

| Variable | What it is |
| --- | --- |
| `ANTHROPIC_API_KEY` | Drafting a data model and chat need it. Without it everything else works |
| `ANTHROPIC_BASE_URL` | An Anthropic-compatible gateway to send requests through instead |
| `ANTHROPIC_ASSISTANT_MODEL` | `claude-opus-5-5` (default) or `claude-sonnet-5-5` for drafting |

Question text, the model's schema and query results the assistant reads are
sent to Anthropic, or to your gateway. Nothing else leaves the machine
except [telemetry](/docs/self-hosting/telemetry).

### Sign-in and email

See [Sign-in and email](/docs/self-hosting/sign-in-and-email).

| Variable | What it is |
| --- | --- |
| `SMTP_CONNECTION_URL` | `smtp://user:password@mail.example.com:587`, or `smtps://` for port 465 |
| `AUTH_RESEND_KEY` | Resend, instead of SMTP |
| `EMAIL_FROM` | The sender, such as `hypequery <login@example.com>`. Required with either |
| `AUTH_DISABLE_USERNAME_PASSWORD` | `true` leaves only the providers below |
| `AUTH_DISABLE_SIGNUP` | `true`: only an invited person may create an account |
| `HYPEQUERY_DEFAULT_ORG_ID`, `HYPEQUERY_DEFAULT_ORG_ROLE` | New accounts join this organisation as `member` (default) or `admin` |
| `AUTH_DOMAINS_WITH_SSO_ENFORCEMENT` | Email domains that must sign in through a provider, comma-separated |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | Google |
| `AUTH_GITHUB_CLIENT_ID`, `AUTH_GITHUB_CLIENT_SECRET` | GitHub |
| `AUTH_GITLAB_CLIENT_ID`, `AUTH_GITLAB_CLIENT_SECRET`, `AUTH_GITLAB_ISSUER` | GitLab; the issuer for a self-managed one |
| `AUTH_MICROSOFT_CLIENT_ID`, `AUTH_MICROSOFT_CLIENT_SECRET`, `AUTH_MICROSOFT_TENANT_ID` | Microsoft Entra ID |
| `AUTH_OIDC_CLIENT_ID`, `AUTH_OIDC_CLIENT_SECRET`, `AUTH_OIDC_ISSUER`, `AUTH_OIDC_NAME` | Any OpenID Connect provider; the name is the button's label |

### Headless init

For an instance created by a script. Each is read when the web service
starts; what already exists is left alone, so a restart changes nothing and
the lines can stay or go.

| Variable | What it is |
| --- | --- |
| `HYPEQUERY_INIT_USER_EMAIL`, `HYPEQUERY_INIT_USER_PASSWORD` | The first account. The password needs at least 10 characters |
| `HYPEQUERY_INIT_USER_NAME` | Its name. Default `Admin` |
| `HYPEQUERY_INIT_ORG_NAME`, `HYPEQUERY_INIT_ORG_SLUG` | An organisation owned by that account, and its first project, served at `{slug}.<customer domain>`. The slug defaults to one made from the name |
| `HYPEQUERY_INIT_PROJECT_NAME` | The project's name. Default `Analytics` |
| `HYPEQUERY_INIT_CLICKHOUSE_URL`, `_USERNAME`, `_PASSWORD`, `_DATABASE` | The project's ClickHouse connection |

A ClickHouse that can't be reached at start-up is reported in the log and
does not stop the start; the connection is then entered in the app. Init does
not publish a model or create an API key: a key's access comes from a
published model.

### Other

| Variable | What it is |
| --- | --- |
| `HYPEQUERY_EE_LICENSE_KEY` | An [enterprise licence](/docs/self-hosting/licence): `hq_ee_…` |
| `TELEMETRY_ENABLED` | `false` turns [telemetry](/docs/self-hosting/telemetry) off. Ignored with a licence key, unless the licence allows it |
| `UPDATE_CHECK_ENABLED` | `false` stops the daily [check for a new release](/docs/self-hosting/upgrades-and-backups#hearing-about-new-releases) |
| `HYPEQUERY_AUTO_MIGRATION_DISABLED` | `true`: the web service does not migrate when it starts. You run migrations yourself before each upgrade |
| `HYPEQUERY_PRIVACY_POLICY_URL`, `HYPEQUERY_TERMS_URL` | Your own, linked from the consent pages your customers see. https |
| `REDIS_URL` | Optional. Lets a reloaded chat rejoin a reply as it streams |
| `DATABASE_POOL_MAX` | Postgres connections the web service may hold. Default 20. Postgres allows 100 in total by default, and the executor holds up to 10 |

## `executor.env`

| Variable | What it is |
| --- | --- |
| `EXECUTOR_DATABASE_URL` | Postgres, as the read-only executor role |
| `HYPEQUERY_EXECUTOR_TOKEN` | The same token as in `web.env` |
| `HYPEQUERY_SEALING_PRIVATE_KEYS` | Opens ClickHouse credentials. Comma-separated, newest first. Never give it to the web service, which refuses to start with it |
| `HYPEQUERY_EXECUTOR_MAX_CONCURRENT`, `_MAX_CONCURRENT_PER_ORGANIZATION`, `_MAX_CONCURRENT_PER_PROJECT` | How many queries run at once |
| `HYPEQUERY_EXECUTOR_MAX_QUEUED`, `HYPEQUERY_EXECUTOR_MAX_QUEUE_WAIT_MS` | How many wait, and for how long |
| `HYPEQUERY_EXECUTOR_QUERY_MAX_EXECUTION_SECONDS`, `_MAX_MEMORY_BYTES`, `_MAX_RESULT_ROWS`, `_MAX_RESULT_BYTES`, `_MAX_THREADS` | The ceiling for one query. A published model's own limits apply below it |

## `shared.env` (web and executor)

Both services must agree on these, which is why they have one file.

| Variable | What it is |
| --- | --- |
| `HYPEQUERY_CLICKHOUSE_ALLOWED_HOSTS` | Private ClickHouse hostnames that may be connected to, comma-separated |
| `HYPEQUERY_CLICKHOUSE_ALLOWED_IP_RANGES` | Private address ranges, as CIDRs |

See [ClickHouse on a private network](/docs/self-hosting/clickhouse).

## What is kept, and for how long

The scheduler inside the web service deletes on these schedules.

| Data | Kept for | With an [enterprise licence](/docs/self-hosting/licence) |
| --- | --- | --- |
| Request logs (API, MCP and assistant requests) | 7 days | 1 to 365 days |
| Chat threads | 90 days after last use | 1 to 730 days |
| Audit events | 400 days | 90 to 3,650 days |
| Usage history | 400 days | |
| Revoked customer grants | 90 days | |
| Expired invitations | 30 days | |

With a licence, Owners and Admins set these for their organisation under
**Settings › Data retention**; there is no variable for them. A shorter period
permanently deletes older data the next time the scheduler runs, so the app
asks first. A longer one uses more Postgres disk, request logs most of all.
See [data retention](https://github.com/hypequery/hypequery/blob/main/cloud/docs/data-retention.md#custom-periods).
