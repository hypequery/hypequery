---
title: "Telemetry"
description: "What a self-hosted hypequery instance reports, what it never sends, and how to turn it off."
---

<!-- Written from cloud/docs/self-hosting/telemetry.md by scripts/self-hosting-docs.mjs. Don't edit it here. -->

A self-hosted instance tells us that it exists and roughly how much it is
used. We use it to decide what to build and whether to offer a hosted
service. This page is the whole of what is sent.

## When

Every 12 hours, from the web service, as one HTTPS `POST` to
`https://hypequery.com/api/telemetry/instances`. Only a production instance
sends it. If the request can't be delivered it is dropped; nothing queues.

Start-up prints whether it is on:

```
[hypequery] Instance telemetry is on: bucketed usage counts, with no names, hosts or query text, go to https://hypequery.com every 12 hours. TELEMETRY_ENABLED=false turns it off.
```

## Turning it off

```bash
# web.env
TELEMETRY_ENABLED=false
```

An instance with a [licence key](/docs/self-hosting/licence) sends it with the licence's id:
that is how licence use is counted. `TELEMETRY_ENABLED=false` is then ignored,
unless your licence allows it. To send reports somewhere else first (to inspect
them, say), set `HYPEQUERY_TELEMETRY_URL`.

## What is sent

```json
{
  "schema": 1,
  "instanceId": "5f0d7d0e-6f0b-4f43-9f43-3d1c5a1d8f10",
  "sentAt": "2026-12-12T10:00:00.000Z",
  "version": "1.4.0",
  "plan": "oss",
  "activated": true,
  "totals": {
    "organizations": "1",
    "users": "2-5",
    "projects": "2-5",
    "connectedProjects": "2-5",
    "publishedProjects": "1"
  },
  "last12h": {
    "gatewayRequests": "101-1000",
    "tenantRequests": "101-1000",
    "endUserRequests": "0",
    "mcpRequests": "6-20",
    "chatTurns": "6-20",
    "embedChatTurns": "0",
    "tenants": "6-20"
  },
  "last7d": { "…": "the same seven counts over seven days" },
  "settings": {
    "assistant": "anthropic-api",
    "signIn": ["password", "oidc"],
    "mail": "smtp",
    "privateClickHouse": true
  }
}
```

| Field | What it is |
| --- | --- |
| `schema` | The version of this format |
| `instanceId` | A random id made when the instance first reports, kept in its database. It is not derived from anything about you |
| `sentAt`, `version`, `plan` | When, which release, and `oss` or `self-hosted:enterprise` |
| `licenseId` | Only from an instance with a licence key: the licence's id. The key itself, and the name on it, are never sent |
| `activated` | Whether a customer or an end user was served in the last seven days |
| `totals` | How many organisations, users and projects exist, and how many projects are connected to ClickHouse and have a published model |
| `last12h`, `last7d` | Requests through project endpoints; those made for one of your customers; those made by a signed-in end user; MCP requests; assistant turns, and those in embeds; distinct customers served |
| `settings.assistant` | `none`, `anthropic-api` or `gateway` |
| `settings.signIn` | Which sign-in methods are on: `password`, `google`, `github`, `gitlab`, `microsoft`, `oidc`. A generic provider is `oidc`, never its name |
| `settings.mail` | `none`, `smtp` or `resend` |
| `settings.privateClickHouse` | Whether a private ClickHouse host or range is allowed |

Every count is a range, never the number: `0`, `1`, `2-5`, `6-20`, `21-100`,
`101-1000`, `1001-10000`, `10001-100000`, `100001+`.

## What is never sent

Hostnames, URLs, IP addresses, organisation, project or customer names,
email addresses, slugs, queries, model definitions, results, API keys or
credentials. Our server sees the address the request comes from, as any
server does. It uses it to limit how often one address can send, and does not
pass it on or store it.

## Where it goes

Our server refuses a report with any field or value not listed here. It
passes the rest to PostHog, in the United States, as one event named
`self_hosted_instance_reported` under the instance id, dated when it arrived.
The event adds one field, `stage`, worked out from the report: `installed`,
`connected`, `published` or `activated`. It creates no person profile and no
location. The receiver is in this repository too:
[`website-next/src/lib/telemetry/instances.ts`](https://github.com/hypequery/hypequery/blob/main/website-next/src/lib/telemetry/instances.ts).

## Nothing else

This report is the only thing an instance sends to hypequery. The daily
[check for a new release](/docs/self-hosting/upgrades-and-backups#hearing-about-new-releases)
asks GitHub, not us, and has its own switch. Browser
product analytics (PostHog), which our hosted service uses, are compiled into
the web image only when `NEXT_PUBLIC_POSTHOG_PROJECT_TOKEN` is given at build
time; the published images are built without one. The assistant sends your
prompts and the data it reads to Anthropic, or to the gateway in
`ANTHROPIC_BASE_URL`, with your own key, and only when you set one.

The payload is built in
[`apps/web/src/lib/self-hosted/telemetry.ts`](https://github.com/hypequery/hypequery/blob/main/cloud/apps/web/src/lib/self-hosted/telemetry.ts)
and a test beside it pins the payload and checks that this page names every
field.
