---
title: "Open source and enterprise"
description: "What the open-source hypequery app includes, what an enterprise licence adds, and how to add a licence key."
---

<!-- Written from cloud/docs/self-hosting/licence.md by scripts/self-hosting-docs.mjs. Don't edit it here. -->

You can run hypequery in production without paying or asking. An enterprise
licence adds features that security and compliance teams ask for.

## What you get

| | Open source | Enterprise |
| --- | --- | --- |
| Data models, releases and rollback | Yes | Yes |
| The assistant, with your own Anthropic key | Yes | Yes |
| Dashboards, chat and embeds for your customers | Yes | Yes |
| REST API, MCP server, React hooks | Yes | Yes |
| Customer isolation, permission sets, row policies | Yes | Yes |
| Single sign-on, with any OpenID Connect provider | Yes | Yes |
| Owner, Admin, Developer and Analyst roles | Yes | Yes |
| Request logs and usage | Yes | Yes |
| Usage limits set by us | None | None |
| Audit log in the app, `audit.list` in the API and CLI | Events are recorded | Yes |
| Audit log export, as CSV or NDJSON | No | Yes |
| [Limit who can create organisations](/docs/self-hosting/sign-in-and-email#who-may-create-an-organisation) | Anyone signed in can | Yes |
| Support | GitHub issues | By agreement |

Everything that keeps your customers' data apart is open source, and so is
every sign-in provider.

Audit events are recorded on every instance and kept for 400 days, so a
licence added later shows the history you already have.

## Get a licence

[Contact us](https://hypequery.com/contact-us?topic=enterprise) for a licence,
or for a trial key. One key covers every instance you run under the agreement,
staging included.

## Add the key

```bash
# web.env
HYPEQUERY_EE_LICENSE_KEY=hq_ee_…
```

Then `docker compose up -d`. The log says what it found:

```
[hypequery] Enterprise licence lic_… (Acme) is valid through 2027-12-31.
```

The key is checked on your machine against a public key in the image, so an
instance with no route to the internet can be licensed. A key that was cut
short or changed stops the start, with the reason in the log.

Owners and Admins see the licence, and what it turns on, under
**Settings › Licence**.

## When a licence ends

1. From 30 days before, Owners and Admins see a notice in the app.
2. For 14 days after the last day, enterprise features stay on.
3. Then they turn off. Nothing else changes: the instance keeps running, and
   no data is deleted.

A limit on who can create organisations is the exception. It stays in place
after the licence ends, so a late renewal never opens your instance up. To
lift it, unset `HYPEQUERY_ALLOWED_ORG_CREATORS`. Do that before you remove the
key: with the limit set and no key, the web service doesn't start.

To renew, replace the key and run `docker compose up -d`.

## Telemetry

An instance with a licence key sends [telemetry](/docs/self-hosting/telemetry) with the
licence's id. An agreement can allow it to be turned off; ask when you get the
key. An instance that can't reach us keeps all its features.

## The code

Enterprise code is in this repository, in `ee/` and `apps/web/src/ee/`, under
its [own licence](https://github.com/hypequery/hypequery/blob/main/cloud/ee/LICENSE): you may read it, and change it for
development and testing, but production use needs an agreement. The rest is
Apache-2.0.
